// Opt-in Developer API transport for the synthetic, local Auth-emulator demo.
// Never enabled merely because a key is present, or for a real agency project.
export function geminiConfiguration() {
	const model = process.env.LOMI_GEMINI_MODEL?.replace(/^models\//, '');
	const key = process.env.GEMINI_API_KEY?.trim();
	if (
		process.env.LOMI_PROVIDER !== 'gemini' ||
		process.env.GUAD_E2E === '1' ||
		!process.env.GOOGLE_CLOUD_PROJECT?.startsWith('demo-') ||
		!/^(localhost|127\.0\.0\.1):\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '') ||
		!model ||
		!/^gemini-[a-zA-Z0-9._-]+$/.test(model) ||
		!key
	)
		return undefined;
	return { model, key };
}

export async function geminiJson(
	payload: unknown,
	system: string,
	schema: Record<string, unknown>
): Promise<unknown> {
	const configuration = geminiConfiguration();
	if (!configuration) throw new Error('Synthetic Gemini demo is not configured');
	const response = await fetch(
		`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(configuration.model)}:generateContent`,
		{
			method: 'POST',
			redirect: 'error',
			signal: AbortSignal.timeout(15000),
			headers: { 'Content-Type': 'application/json', 'x-goog-api-key': configuration.key },
			body: JSON.stringify({
				systemInstruction: { parts: [{ text: system }] },
				contents: [{ role: 'user', parts: [{ text: JSON.stringify(payload) }] }],
				generationConfig: {
					temperature: 0,
					maxOutputTokens: 3000,
					responseMimeType: 'application/json',
					responseJsonSchema: schema
				}
			})
		}
	);
	// No raw provider error, request content or credential reaches logs/UI.
	if (!response.ok) throw new Error('Gemini demo request failed');
	const data = await response.json();
	const candidate = data.candidates?.[0];
	if (candidate?.finishReason !== 'STOP') throw new Error('Gemini demo response incomplete');
	const raw = (candidate.content?.parts ?? [])
		.filter(
			(part: { thought?: boolean; text?: string }) => !part.thought && typeof part.text === 'string'
		)
		.map((part: { text: string }) => part.text)
		.join('');
	if (!raw || raw.length > 50000) throw new Error('Gemini demo response invalid');
	return JSON.parse(raw);
}
