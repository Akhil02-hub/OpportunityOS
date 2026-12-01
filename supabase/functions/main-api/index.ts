import { Hono } from 'hono';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { callAI } from '../_shared/ai.ts';
import { corsHeaders } from '../_shared/cors.ts';

const app = new Hono();

app.use('*', async (c, next) => {
    for (const [name, value] of Object.entries(corsHeaders)) {
        c.header(name, value);
    }
    await next();
});

app.all('/discover-web', async (c) => {
    if (c.req.method === 'OPTIONS') return c.body(null, 204);
    if (c.req.method !== 'POST') return c.json({ error: 'Method not allowed' }, 405);

    try {
        const auth = c.req.header('Authorization') ?? '';
        const sb = createClient(
            Deno.env.get('SUPABASE_URL')!,
            Deno.env.get('SUPABASE_ANON_KEY')!,
            { global: { headers: { Authorization: auth } } }
        );
        const { data: userData } = await sb.auth.getUser();
        if (!userData?.user) return c.json({ error: 'Unauthenticated' }, 401);
        const userId = userData.user.id;

        const apiKey = Deno.env.get('SERPAPI_KEY');
        if (!apiKey) return c.json({ error: 'SERPAPI_KEY not configured in secrets' }, 500);

        const [profile, skills, prefs] = await Promise.all([
            sb.from('profiles').select('*').eq('user_id', userId).maybeSingle(),
            sb.from('skills').select('name').eq('user_id', userId),
            sb.from('preferences').select('*').eq('user_id', userId).maybeSingle(),
        ]);

        const skillList = (skills.data || []).map((s) => s.name).slice(0, 4).join(' ');
        const country = profile.data?.country || prefs.data?.countries?.[0] || 'India';
        const query = (skillList ? `${skillList} internship` : 'internship') + ` ${country} 2025`;

        let totalAdded = 0;
        const inserted: any[] = [];

        const jobsUrl = `https://serpapi.com/search.json?engine=google_jobs&q=${encodeURIComponent(query)}&gl=${country.toLowerCase()}&api_key=${apiKey}`;
        const jobsRes = await fetch(jobsUrl);
        const jobsData = jobsRes.ok ? await jobsRes.json() : {};

        for (const j of jobsData.jobs_results || []) {
            const applyUrl = j.apply_options?.[0]?.link || j.share_link || j.related_links?.[0]?.link;
            if (!applyUrl) continue;
            const { error } = await sb.from('opportunities').insert({
                submitted_by: userId,
                title: (j.title || 'Opportunity').slice(0, 200),
                organization: j.company_name || null,
                location: j.location || null,
                country,
                remote: /remote/i.test(j.location || ''),
                description: (j.description || '').slice(0, 2000),
                application_url: applyUrl,
                source_url: j.share_link || applyUrl,
                compensation: j.detected_extensions?.salary || null,
                availability_status: 'open',
                category: 'Job',
                discovered_at: new Date().toISOString(),
            });
            if (!error) {
                totalAdded++;
                inserted.push(applyUrl);
            }
        }

        const webQuery = `scholarship OR fellowship ${skillList || 'students'} ${country} 2025 apply`;
        const webUrl = `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(webQuery)}&num=10&api_key=${apiKey}`;
        const webRes = await fetch(webUrl);
        const webData = webRes.ok ? await webRes.json() : {};

        for (const r of webData.organic_results || []) {
            if (!r.link || !r.title) continue;
            if (!/(apply|scholarship|fellowship|grant|program)/i.test(r.title + ' ' + (r.snippet || '') + ' ' + r.link)) continue;
            const { error } = await sb.from('opportunities').insert({
                submitted_by: userId,
                title: r.title.slice(0, 200),
                organization: (() => { try { return new URL(r.link).hostname.replace(/^www\./, ''); } catch { return null; } })(),
                description: (r.snippet || '').slice(0, 2000),
                application_url: r.link,
                source_url: r.link,
                availability_status: 'open',
                category: /scholarship/i.test(r.title + r.snippet) ? 'Scholarship' : 'Fellowship',
                discovered_at: new Date().toISOString(),
            });
            if (!error) {
                totalAdded++;
                inserted.push(r.link);
            }
        }

        return c.json({ ok: true, added: totalAdded, queries: [query, webQuery] });
    } catch (e) {
        return c.json({ error: (e as Error).message }, 500);
    }
});

app.all('/health-check', async (c) => {
    if (c.req.method === 'OPTIONS') return c.text('ok');
    return c.json({
        ok: true,
        time: new Date().toISOString(),
        ai_configured: !!Deno.env.get('AI_API_KEY'),
        ai_model: Deno.env.get('AI_MODEL') || null,
    });
});

app.all('/notifications', async (c) => {
    if (c.req.method === 'OPTIONS') return c.text('ok');
    try {
        const admin = createClient(
            Deno.env.get('SUPABASE_URL')!,
            Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
        );
        const { data: apps } = await admin
            .from('applications')
            .select('id,user_id,status,opportunities(deadline,title)')
            .in('status', ['drafting', 'awaiting_approval', 'approved']);
        const horizon = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
        let created = 0;
        for (const a of apps || []) {
            const dl = (a as any).opportunities?.deadline;
            if (!dl || dl > horizon) continue;
            const { data: existing } = await admin
                .from('notifications')
                .select('id')
                .eq('user_id', a.user_id)
                .ilike('title', `%${(a as any).opportunities.title}%`)
                .gte('created_at', new Date(Date.now() - 3 * 86400_000).toISOString())
                .maybeSingle();
            if (existing) continue;
            await admin.from('notifications').insert({
                user_id: a.user_id,
                type: 'deadline',
                title: `Deadline approaching: ${(a as any).opportunities.title}`,
                body: `Deadline ${dl}. Application status: ${a.status}.`,
            });
            created++;
        }
        return c.json({ ok: true, created });
    } catch (e) {
        return c.json({ error: (e as Error).message }, 500);
    }
});

app.all('/opportunity-sync', async (c) => {
    if (c.req.method === 'OPTIONS') return c.body(null, 204);
    if (c.req.method !== 'POST') return c.json({ error: 'Method not allowed' }, 405);

    try {
        const auth = c.req.header('Authorization') ?? '';
        const sb = createClient(
            Deno.env.get('SUPABASE_URL')!,
            Deno.env.get('SUPABASE_ANON_KEY')!,
            { global: { headers: { Authorization: auth } } }
        );
        const { data: userData, error: userErr } = await sb.auth.getUser();
        if (userErr || !userData?.user) return c.json({ error: 'Unauthenticated' }, 401);
        const userId = userData.user.id;

        const body = await c.req.json().catch(() => ({}));
        const { source_id, test_only } = body;

        const { data: sources } = await sb
            .from('opportunity_sources')
            .select('*')
            .eq('user_id', userId)
            .eq('enabled', true);
        const targets = source_id
            ? (sources || []).filter((s: any) => s.id === source_id)
            : (sources || []);

        const results: any[] = [];
        let totalNew = 0;

        for (const src of targets) {
            const { data: run } = await sb.from('sync_runs').insert({
                user_id: userId, source_id: src.id, status: 'running',
            }).select().single();

            let found = 0, added = 0, error: string | null = null;

            try {
                if (src.integration_type === 'manual') {
                    // nothing to fetch
                } else if (src.integration_type === 'rss') {
                    const endpoint = src.config?.endpoint;
                    if (!endpoint) throw new Error('Missing RSS endpoint');
                    const r = await fetch(endpoint);
                    if (!r.ok) throw new Error(`Feed returned ${r.status}`);
                    if (!test_only) {
                        const xml = await r.text();
                        const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
                        found = items.length;
                        for (const item of items.slice(0, 50)) {
                            const title = (item.match(/<title>([\s\S]*?)<\/title>/) || [, ''])[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim();
                            const link = (item.match(/<link>([\s\S]*?)<\/link>/) || [, ''])[1].trim();
                            const desc = (item.match(/<description>([\s\S]*?)<\/description>/) || [, ''])[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim();
                            if (!title || !link) continue;
                            const { error: insErr } = await sb.from('opportunities').insert({
                                submitted_by: userId, source_id: src.id,
                                title, organization: null, category: null,
                                description: desc.slice(0, 2000),
                                application_url: link, source_url: link,
                                availability_status: 'open',
                                discovered_at: new Date().toISOString(),
                            });
                            if (!insErr) added++;
                        }
                    }
                } else if (src.integration_type === 'api') {
                    throw new Error('API connector not implemented — requires credentials & spec');
                } else {
                    throw new Error(`Unknown integration type: ${src.integration_type}`);
                }
            } catch (e) {
                error = (e as Error).message;
            }

            if (run) {
                await sb.from('sync_runs').update({
                    status: error ? 'failed' : 'completed',
                    finished_at: new Date().toISOString(),
                    records_found: found,
                    records_new: added,
                    error,
                }).eq('id', run.id);
            }

            await sb.from('opportunity_sources').update({
                last_synced_at: new Date().toISOString(),
                last_error: error,
                records_count: (src.records_count || 0) + added,
            }).eq('id', src.id);

            totalNew += added;
            results.push({ source: src.name, added, found, error });
        }

        return c.json({
            ok: true,
            new_records: totalNew,
            results,
            message: test_only ? 'Source test complete' : 'Sync complete',
        });
    } catch (e) {
        return c.json({ error: (e as Error).message }, 500);
    }
});

app.all('/document-generator', async (c) => {
    if (c.req.method === 'OPTIONS') return c.body(null, 204);
    if (c.req.method !== 'POST') return c.json({ error: 'Method not allowed' }, 405);

    try {
        const auth = c.req.header('Authorization') ?? '';
        const sb = createClient(
            Deno.env.get('SUPABASE_URL')!,
            Deno.env.get('SUPABASE_ANON_KEY')!,
            { global: { headers: { Authorization: auth } } }
        );
        const { data: userData, error: userErr } = await sb.auth.getUser();
        if (userErr || !userData?.user) return c.json({ error: 'Unauthenticated' }, 401);
        const userId = userData.user.id;

        const { opportunity_id } = await c.req.json();
        if (!opportunity_id) return c.json({ error: 'opportunity_id required' }, 400);

        const { data: opp } = await sb.from('opportunities').select('*').eq('id', opportunity_id).single();
        if (!opp) return c.json({ error: 'Opportunity not found' }, 404);

        const { data: existing } = await sb
            .from('applications')
            .select('*')
            .eq('user_id', userId)
            .eq('opportunity_id', opportunity_id)
            .not('status', 'in', '(rejected,withdrawn,expired)')
            .maybeSingle();

        if (existing) return c.json({ ok: true, application: existing, reused: true });

        const { data: application, error: appErr } = await sb.from('applications').insert({
            user_id: userId,
            opportunity_id,
            status: 'drafting',
            submission_method: 'assisted',
        }).select().single();
        if (appErr) return c.json({ error: appErr.message }, 500);

        await sb.from('application_events').insert({
            user_id: userId,
            application_id: application.id,
            type: 'draft_created',
        });

        return c.json({ ok: true, application });
    } catch (e) {
        return c.json({ error: (e as Error).message }, 500);
    }
});

app.all('/application-preparation', async (c) => {
    if (c.req.method === 'OPTIONS') return c.body(null, 204);
    if (c.req.method !== 'POST') return c.json({ error: 'Method not allowed' }, 405);

    try {
        const auth = c.req.header('Authorization') ?? '';
        const sb = createClient(
            Deno.env.get('SUPABASE_URL')!,
            Deno.env.get('SUPABASE_ANON_KEY')!,
            { global: { headers: { Authorization: auth } } }
        );
        const { data: userData, error: userErr } = await sb.auth.getUser();
        if (userErr || !userData?.user) return c.json({ error: 'Unauthenticated' }, 401);
        const userId = userData.user.id;

        const { opportunity_id, application_id, type = 'resume' } = await c.req.json();
        if (!opportunity_id) return c.json({ error: 'opportunity_id required' }, 400);

        const { data: opp } = await sb.from('opportunities').select('*').eq('id', opportunity_id).single();
        if (!opp) return c.json({ error: 'Opportunity not found' }, 404);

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
            return c.json({ error: (err as Error).message }, 500);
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
        if (insErr) return c.json({ error: insErr.message }, 500);

        return c.json({ ok: true, document: inserted });
    } catch (e) {
        return c.json({ error: (e as Error).message }, 500);
    }
});

app.all('/eligibility-engine', async (c) => {
    if (c.req.method === 'OPTIONS') return c.body(null, 204);
    if (c.req.method !== 'POST') return c.json({ error: 'Method not allowed' }, 405);

    try {
        const auth = c.req.header('Authorization') ?? '';
        const sb = createClient(
            Deno.env.get('SUPABASE_URL')!,
            Deno.env.get('SUPABASE_ANON_KEY')!,
            { global: { headers: { Authorization: auth } } }
        );
        const { data: userData, error: userErr } = await sb.auth.getUser();
        if (userErr || !userData?.user) return c.json({ error: 'Unauthenticated' }, 401);
        const userId = userData.user.id;

        const { opportunity_id } = await c.req.json();
        if (!opportunity_id) return c.json({ error: 'opportunity_id required' }, 400);

        const { data: opp } = await sb.from('opportunities').select('*').eq('id', opportunity_id).single();
        if (!opp) return c.json({ error: 'Opportunity not found' }, 404);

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

        return c.json(result);
    } catch (e) {
        return c.json({ error: (e as Error).message }, 500);
    }
});

Deno.serve(app.fetch);
