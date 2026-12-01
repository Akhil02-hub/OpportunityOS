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
        const { data: userData, error: userErr } = await sb.auth.getUser();
        if (userErr || !userData?.user) return json({ error: 'Unauthenticated' }, 401);
        const userId = userData.user.id;

        const { opportunity_id } = await req.json();
        if (!opportunity_id) return json({ error: 'opportunity_id required' }, 400);

        const { data: opp } = await sb.from('opportunities').select('*').eq('id', opportunity_id).single();
        if (!opp) return json({ error: 'Opportunity not found' }, 404);

        const { data: existing } = await sb
            .from('applications')
            .select('*')
            .eq('user_id', userId)
            .eq('opportunity_id', opportunity_id)
            .not('status', 'in', '(rejected,withdrawn,expired)')
            .maybeSingle();

        if (existing) return json({ ok: true, application: existing, reused: true });

        const { data: app, error: appErr } = await sb.from('applications').insert({
            user_id: userId,
            opportunity_id,
            status: 'drafting',
            submission_method: 'assisted',
        }).select().single();
        if (appErr) return json({ error: appErr.message }, 500);

        await sb.from('application_events').insert({
            user_id: userId,
            application_id: app.id,
            type: 'draft_created',
        });

        return json({ ok: true, application: app });
    } catch (e) {
        return json({ error: (e as Error).message }, 500);
    }
});