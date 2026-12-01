import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { json, preflight } from '../_shared/cors.ts';
import { callAI } from '../_shared/ai.ts';

serve(async (req) => {
    if (req.method === 'OPTIONS') return preflight();
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

    try {
        const auth = req.headers.get('Authorization') ?? '';
        const sb = createClient(
            Deno.env.get('SUPABASE_URL')!,
            Deno.env.get('SUPABASE_ANON_KEY')!,
            { global: { headers: { Authorization: auth } } }
        );
        const { data: userData, error: userErr } = await sb.auth.getUser();
        if (userErr || !userData?.user) return json({ error: 'Unauthenticated' }, 401);
        const userId = userData.user.id;

        const { opportunity_id } = await req.json();
        if (!opportunity_id) return json({ error: 'opportunity_id required' }, 400);

        const { data: opp } = await sb.from('opportunities').select('*').eq('id', opportunity_id).single();
        if (!opp) return json({ error: 'Opportunity not found' }, 404);

        const [profile, education, skills, projects, experience, preferences] = await Promise.all([
            sb.from('profiles').select('*').eq('user_id', userId).maybeSingle(),
            sb.from('education').select('*').eq('user_id', userId),
            sb.from('skills').select('*').eq('user_id', userId),
            sb.from('projects').select('*').eq('user_id', userId),
            sb.from('experience').select('*').eq('user_id', userId),
            sb.from('preferences').select('*').eq('user_id', userId).maybeSingle(),
        ]);

        const ctx = {
            profile: profile.data || {},
            education: education.data || [],
            skills: skills.data || [],
            projects: projects.data || [],
            experience: experience.data || [],
            preferences: preferences.data || {},
            opportunity: opp,
        };

        const system = `You are an eligibility and matching engine. Return STRICT JSON only:
{
  "score": integer 0-100,
  "eligibility_status": "eligible" | "possibly_eligible" | "not_eligible" | "insufficient_information",
  "matching_qualifications": string[],
  "missing_qualifications": string[],
  "relevant_projects": string[],
  "relevant_skills": string[],
  "potential_problems": string[],
  "recommendation": "apply" | "consider" | "skip",
  "explanation": string
}
Rules:
- Check MANDATORY requirements first. If a mandatory requirement is clearly not met, eligibility_status = "not_eligible" and score <= 40.
- If information is unknown, do NOT assume it is satisfied. Use "possibly_eligible" and list missing info.
- Never invent facts.`;

        const userMsg = `USER PROFILE:\n${JSON.stringify(ctx, null, 2)}\n\nAnalyse the opportunity against the user profile and return JSON only.`;

        let result;
        try {
            const raw = await callAI(
                [
                    { role: 'system', content: system },
                    { role: 'user', content: userMsg },
                ],
                { json: true }
            );
            result = JSON.parse(raw);
        } catch (err) {
            const skillNames = new Set((ctx.skills as any[]).map((s) => (s.name || '').toLowerCase()));
            const required = (opp.required_skills || []).map((s: string) => s.toLowerCase());
            const skillHits = required.filter((r) => skillNames.has(r)).length;
            const base = required.length ? Math.round((skillHits / required.length) * 60) : 40;
            result = {
                score: base,
                eligibility_status: 'insufficient_information',
                matching_qualifications: [],
                missing_qualifications: required.filter((r) => !skillNames.has(r)),
                relevant_projects: (ctx.projects as any[]).slice(0, 3).map((p) => p.name),
                relevant_skills: [...skillNames].slice(0, 8),
                potential_problems: ['AI provider not configured — heuristic score only'],
                recommendation: 'consider',
                explanation: `Fallback matching: ${(err as Error).message}`,
            };
        }

        await sb.from('opportunity_matches').upsert(
            {
                user_id: userId,
                opportunity_id,
                score: Math.max(0, Math.min(100, Number(result.score) || 0)),
                eligibility_status: result.eligibility_status || 'insufficient_information',
                matching_qualifications: result.matching_qualifications || [],
                missing_qualifications: result.missing_qualifications || [],
                relevant_projects: result.relevant_projects || [],
                relevant_skills: result.relevant_skills || [],
                potential_problems: result.potential_problems || [],
                recommendation: result.recommendation || '',
                explanation: result.explanation || '',
                computed_at: new Date().toISOString(),
            },
            { onConflict: 'user_id,opportunity_id' }
        );

        return json(result);
    } catch (e) {
        return json({ error: (e as Error).message }, 500);
    }
});