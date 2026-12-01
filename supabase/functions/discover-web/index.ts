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

        const apiKey = Deno.env.get('SEARCH_API_KEY');
        if (!apiKey) return json({ error: 'SEARCH_API_KEY not configured in secrets' }, 500);

        // Build query from profile
        const [profile, skills, prefs] = await Promise.all([
            sb.from('profiles').select('*').eq('user_id', userId).maybeSingle(),
            sb.from('skills').select('name').eq('user_id', userId),
            sb.from('preferences').select('*').eq('user_id', userId).maybeSingle(),
        ]);

        const skillList = (skills.data || []).map((s) => s.name).slice(0, 6).join(' ');
        const cats = ((prefs.data?.categories || []) as string[]).join(' OR ') || 'internship OR scholarship OR fellowship';
        const country = profile.data?.country || prefs.data?.countries?.[0] || '';

        const queries = [
            `${skillList} internship ${country} 2025 apply`,
            `${skillList} entry level job remote 2025`,
            `${cats} ${skillList} ${country} apply 2025`,
        ].filter((q) => q.trim().length > 5);

        let totalAdded = 0;
        const inserted: any[] = [];

        for (const q of queries) {
            const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=20`;
            const res = await fetch(url, {
                headers: { 'Accept': 'application/json', 'X-Subscription-Token': apiKey },
            });
            if (!res.ok) continue;
            const data = await res.json();
            const results = data.web?.results || [];

            for (const r of results) {
                if (!r.url || !r.title) continue;
                // Skip obvious non-opportunity pages
                if (!/(job|career|apply|internship|scholarship|fellowship|hiring|opportunit)/i.test(r.url + ' ' + r.title + ' ' + (r.description || ''))) continue;

                const { error } = await sb.from('opportunities').insert({
                    submitted_by: userId,
                    title: r.title.slice(0, 200),
                    organization: new URL(r.url).hostname.replace(/^www\./, ''),
                    description: (r.description || '').slice(0, 2000),
                    application_url: r.url,
                    source_url: r.url,
                    availability_status: 'open',
                    category: /scholarship/i.test(r.title + r.description) ? 'Scholarship'
                        : /fellowship/i.test(r.title + r.description) ? 'Fellowship'
                            : /research/i.test(r.title + r.description) ? 'Research'
                                : /intern/i.test(r.title + r.description) ? 'Internship' : 'Job',
                    discovered_at: new Date().toISOString(),
                });
                if (!error) { totalAdded++; inserted.push(r.url); }
            }
        }

        return json({ ok: true, added: totalAdded, urls: inserted.slice(0, 5) });
    } catch (e) {
        return json({ error: (e as Error).message }, 500);
    }
});