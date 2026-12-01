import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { json, preflight } from '../_shared/cors.ts';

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
        const { data: userData } = await sb.auth.getUser();
        if (!userData?.user) return json({ error: 'Unauthenticated' }, 401);
        const userId = userData.user.id;

        const apiKey = Deno.env.get('SERPAPI_KEY');
        if (!apiKey) return json({ error: 'SERPAPI_KEY not configured in secrets' }, 500);

        // Build query from profile
        const [profile, skills, prefs] = await Promise.all([
            sb.from('profiles').select('*').eq('user_id', userId).maybeSingle(),
            sb.from('skills').select('name').eq('user_id', userId),
            sb.from('preferences').select('*').eq('user_id', userId).maybeSingle(),
        ]);

        const skillList = (skills.data || []).map((s) => s.name).slice(0, 4).join(' ');
        const country = profile.data?.country || prefs.data?.countries?.[0] || 'India';

        // SerpAPI free tier = 100 searches/month → use ONE query per run
        const query = (skillList ? `${skillList} internship` : 'internship') + ` ${country} 2025`;

        let totalAdded = 0;
        const inserted: any[] = [];

        // ---- Google Jobs engine (structured listings) ----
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
                country: country,
                remote: /remote/i.test(j.location || ''),
                description: (j.description || '').slice(0, 2000),
                application_url: applyUrl,
                source_url: j.share_link || applyUrl,
                compensation: j.detected_extensions?.salary || null,
                availability_status: 'open',
                category: 'Job',
                discovered_at: new Date().toISOString(),
            });
            if (!error) { totalAdded++; inserted.push(applyUrl); }
        }

        // ---- Google Web (scholarships / fellowships — separate budget) ----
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
            if (!error) { totalAdded++; inserted.push(r.link); }
        }

        return json({ ok: true, added: totalAdded, queries: [query, webQuery] });
    } catch (e) {
        return json({ error: (e as Error).message }, 500);
    }
});