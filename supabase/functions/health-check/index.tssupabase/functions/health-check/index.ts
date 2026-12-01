import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { corsHeaders, json } from '../_shared/cors.ts';

serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    const aiConfigured = !!Deno.env.get('AI_API_KEY');
    return json({
        ok: true,
        time: new Date().toISOString(),
        ai_configured: aiConfigured,
        ai_model: Deno.env.get('AI_MODEL') || null,
    });
});