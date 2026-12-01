import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsHeaders, json } from '../_shared/cors.ts';

// Real connector framework. Currently supports `manual` (no-op) and `rss` (fetch + parse).
// Authorized APIs must be added as separate cases with their own credentials.

serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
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

        const body = await req.json().catch(() => ({}));
        const { source_id, test_only } = body;

        const { data: sources } = await sb
            .from('opportunity_sources')
            .select('*')
            .eq('user_id', userId)
            .eq('enabled', true);
        const targets = source_id ? (sources || []).filter((s: any) => s.id === source_id) : (sources || []);

        const results: any[] = [];
        let totalNew = 0;

        for (const src of targets) {
            const { data: run } = await sb.from('sync_runs').insert({
                user_id: userId, source_id: src.id, status: 'running',
            }).select().single();

            let found = 0, added = 0, error: string | null = null;

            try {
                if (src.integration_type === 'manual') {
                    // Nothing to sync — manual sources rely on user-submitted records.
                } else if (src.integration_type === 'rss') {
                    const endpoint = src.config?.endpoint;
                    if (!endpoint) throw new Error('Missing RSS endpoint');
                    if (test_only) {
                        const r = await fetch(endpoint, { method: 'GET' });
                        if (!r.ok) throw new Error(`Feed returned ${r.status}`);
                    } else {
                        const r = await fetch(endpoint);
                        if (!r.ok) throw new Error(`Feed returned ${r.status}`);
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

            await sb.from('sync_runs').update({
                status: error ? 'failed' : 'completed',
                finished_at: new Date().toISOString(),
                records_found: found,
                records_new: added,
                error,
            }).eq('id', run.id);

            await sb.from('opportunity_sources').update({
                last_synced_at: new Date().toISOString(),
                last_error: error,
                records_count: (src.records_count || 0) + added,
            }).eq('id', src.id);

            totalNew += added;
            results.push({ source: src.name, added, found, error });
        }

        return json({
            ok: true,
            new_records: totalNew,
            results,
            message: test_only ? 'Source test complete' : 'Sync complete',
        });
    } catch (e) {
        return json({ error: (e as Error).message }, 500);
    }
});