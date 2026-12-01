import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { json, preflight } from '../_shared/cors.ts';

serve(async (req) => {
    if (req.method === 'OPTIONS') return preflight();
    return json({
        ok: true,
        time: new Date().toISOString(),
        ai_configured: !!Deno.env.get('AI_API_KEY'),
        ai_model: Deno.env.get('AI_MODEL') || null,
    });
});