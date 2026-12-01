// Provider-independent AI call (OpenAI-compatible chat completions)
export interface AIMessage { role: 'system' | 'user' | 'assistant'; content: string; }

export async function callAI(messages: AIMessage[], opts: { json?: boolean; temperature?: number } = {}) {
    const apiKey = Deno.env.get('AI_API_KEY');
    const baseUrl = Deno.env.get('AI_BASE_URL') || 'https://api.openai.com/v1';
    const model = Deno.env.get('AI_MODEL') || 'gpt-4o-mini';
    if (!apiKey) {
        throw new Error('AI provider not configured: set AI_API_KEY in Edge Function secrets');
    }
    const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
            model,
            messages,
            temperature: opts.temperature ?? 0.2,
            ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
        }),
    });
    if (!res.ok) {
        const text = await res.text();
        throw new Error(`AI provider error (${res.status}): ${text.slice(0, 400)}`);
    }
    const data = await res.json();
    return data.choices?.[0]?.message?.content ?? '';
}