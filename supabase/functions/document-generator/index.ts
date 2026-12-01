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

        const { opportunity_id, application_id, type = 'resume' } = await req.json();
        if (!opportunity_id) return json({ error: 'opportunity_id required' }, 400);

        const { data: opp } = await sb.from('opportunities').select('*').eq('id', opportunity_id).single();
        if (!opp) return json({ error: 'Opportunity not found' }, 404);

        const [profile, education, skills, projects, experience, achievements, certifications] = await Promise.all([
            sb.from('profiles').select('*').eq('user_id', userId).maybeSingle(),
            sb.from('education').select('*').eq('user_id', userId),
            sb.from('skills').select('*').eq('user_id', userId),
            sb.from('projects').select('*').eq('user_id', userId).eq('archived', false),
            sb.from('experience').select('*').eq('user_id', userId),
            sb.from('achievements').select('*').eq('user_id', userId),
            sb.from('certifications').select('*').eq('user_id', userId),
        ]);

        const factSheet = {
            profile: profile.data || {},
            education: education.data || [],
            skills: skills.data || [],
            projects: projects.data || [],
            experience: experience.data || [],
            achievements: achievements.data || [],
            certifications: certifications.data || [],
            opportunity: opp,
        };

        const typePrompt: Record<string, string> = {
            resume: 'Generate an ATS-friendly one-page resume tailored to this opportunity. Plain text, clear sections.',
            cv: 'Generate an academic CV. Sections: contact, education, research/projects, experience, skills, achievements.',
            cover_letter: 'Generate a professional cover letter under 350 words, addressed to the opportunity organization.',
            sop: 'Generate a Statement of Purpose under 600 words referencing the user’s real background and the opportunity.',
            portfolio: 'Generate a project portfolio document listing relevant projects with real details.',
            founder_profile: 'Generate a founder profile for accelerator applications.',
            personal_statement: 'Generate a personal statement under 500 words.',
        };

        const system = `You are an elite career writer. ABSOLUTE RULES:
- NEVER invent skills, employment, results, scores, awards, metrics or qualifications.
- ONLY use facts explicitly present in the supplied fact sheet.
- If information is missing, write nothing rather than fabricating.
- Return ONLY the document text, no preamble or markdown fences.`;

        const userMsg = `${typePrompt[type] || typePrompt.resume}\n\nFACT SHEET (only use these facts):\n${JSON.stringify(factSheet, null, 2)}`;

        let content = '';
        try {
            content = await callAI(
                [
                    { role: 'system', content: system },
                    { role: 'user', content: userMsg },
                ],
                { temperature: 0.3 }
            );
        } catch (err) {
            return json({ error: (err as Error).message }, 500);
        }

        const title = `${type.replace('_', ' ')} — ${opp.title}`;
        const { data: inserted, error: insErr } = await sb.from('generated_documents').insert({
            user_id: userId,
            opportunity_id,
            application_id: application_id || null,
            type,
            title,
            content,
            content_json: { generated_from: factSheet },
        }).select().single();
        if (insErr) return json({ error: insErr.message }, 500);

        return json({ ok: true, document: inserted });
    } catch (e) {
        return json({ error: (e as Error).message }, 500);
    }
});