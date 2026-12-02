// Provider-independent AI call (OpenAI-compatible chat completions)
export interface AIMessage { role: 'system' | 'user' | 'assistant'; content: string; }

export async function callAI(messages: AIMessage[], opts: { json?: boolean; temperature?: number } = {}) {
    const apiKey = Deno.env.get('AI_API_KEY');
    const baseUrl = (Deno.env.get('AI_BASE_URL') || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
    const model = Deno.env.get('AI_MODEL') || 'llama-3.3-70b-versatile';
    if (!apiKey) {
        throw new Error('AI provider not configured: set AI_API_KEY in Edge Function secrets');
    }
    const body: Record<string, unknown> = {
        model,
        messages,
        temperature: opts.temperature ?? 0.2,
    };
    if (opts.json) body.response_format = { type: 'json_object' };

    const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
    });
    if (!res.ok) {
        const text = await res.text();
        throw new Error(`AI provider error (${res.status}): ${text.slice(0, 400)}`);
    }
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
        throw new Error('AI provider returned an empty response');
    }
    return content;
}