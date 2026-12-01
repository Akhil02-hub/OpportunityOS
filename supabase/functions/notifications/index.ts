import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsHeaders, json } from '../_shared/cors.ts';

// Scheduled deadline-scan. Run via Supabase cron with service role key in secrets.
// Inserts reminder notifications for upcoming deadlines (7 days ahead) — deduplicated.

serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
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
        return json({ ok: true, created });
    } catch (e) {
        return json({ error: (e as Error).message }, 500);
    }
});