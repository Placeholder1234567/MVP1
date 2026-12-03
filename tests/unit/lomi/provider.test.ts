import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Tx } from '../../../src/lib/server/db';
import type { CurrentUser } from '../../../src/lib/server/services/auth';
const f = vi.hoisted(() => ({
	request: vi.fn(),
	person: vi.fn(),
	counts: vi.fn(),
	record: vi.fn()
}));
vi.mock('google-auth-library', () => ({
	GoogleAuth: class {
		async getClient() {
			return { request: f.request };
		}
	}
}));
vi.mock('../../../src/lib/server/services/lomi/lomi.queries', () => ({
	personContext: f.person,
	invocationCounts: f.counts,
	recordInvocation: f.record
}));
vi.mock('../../../src/lib/server/db', () => ({
	withService: async (fn: (tx: unknown) => unknown) => fn({})
}));
import {
	draftNote,
	editSection,
	routeObservations,
	LomiRateLimitError,
	transcribeAudio,
	lomiCapabilities
} from '../../../src/lib/server/services/lomi';
const user = { agencyId: 'agency', profileId: 'profile', features: ['goals'] } as CurrentUser;
beforeEach(() => {
	vi.clearAllMocks();
	f.person.mockResolvedValue({ firstName: 'Synthetic', goals: [] });
	f.counts.mockResolvedValue([]);
	vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'demo');
	vi.stubEnv('VERTEX_REGION', 'us-central1');
	vi.stubEnv('LOMI_MODEL', 'fixture-model');
	vi.stubEnv('LOMI_PROVIDER', '');
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});
it('falls back on malformed provider output without exposing the provider error', async () => {
	f.request.mockResolvedValue({ data: { content: [{ type: 'text', text: 'invalid JSON' }] } });
	const result = await draftNote({} as Tx, user, {
		clientId: 'person',
		type: 'shift',
		prompt: 'Ate lunch.'
	});
	expect(result.fallback).toBe(true);
	expect(result.content.meals).toBe('Ate lunch.');
});
it('enforces user limits before transmitting a prompt', async () => {
	f.counts.mockResolvedValue(
		Array.from({ length: 10 }, () => ({ profileId: 'profile', meta: { task: 'draft' } }))
	);
	await expect(
		draftNote({} as Tx, user, { clientId: 'person', type: 'shift', prompt: 'Test.' })
	).rejects.toBeInstanceOf(LomiRateLimitError);
	expect(f.request).not.toHaveBeenCalled();
	expect(f.record).not.toHaveBeenCalled();
});
it('uses only allowed section keys from the provider and records the invocation without its text', async () => {
	f.request.mockResolvedValue({
		data: {
			content: [
				{
					type: 'text',
					text: JSON.stringify({
						activities: 'Test activity.',
						meals: '',
						mood: '',
						health: '',
						extra: 'discard'
					})
				}
			]
		}
	});
	const result = await draftNote({} as Tx, user, {
		clientId: 'person',
		type: 'shift',
		prompt: 'Test activity.'
	});
	expect(result.fallback).toBe(false);
	expect(result.content).not.toHaveProperty('extra');
	expect(f.record).toHaveBeenCalledWith({}, 'agency', 'profile', 'draft');
});
it('replaces a transcription provider error with a safe message', async () => {
	vi.stubEnv('STT_RECOGNIZER', 'projects/demo/locations/us-central1/recognizers/test');
	f.request.mockRejectedValue(new Error('Private upstream audio payload'));
	await expect(
		transcribeAudio(user, { audio: 'dGVzdA==', mimeType: 'audio/webm' })
	).rejects.toThrow('Could not transcribe this recording.');
});

it('uses server-loaded goals and accepts only grounded references', async () => {
	f.person.mockResolvedValue({
		firstName: 'Synthetic',
		goals: [{ id: 'active', text: 'Brush teeth', area: 'Daily living' }]
	});
	f.request.mockResolvedValue({
		data: {
			content: [
				{
					type: 'text',
					text: JSON.stringify({
						activities: 'Brushed teeth.',
						meals: '',
						mood: '',
						health: '',
						goalReferences: [
							{ goalId: 'active', evidence: 'Brushed teeth.', trials: ['Independent'] },
							{ goalId: 'another-person', evidence: 'Brushed teeth.' }
						]
					})
				}
			]
		}
	});
	const result = await draftNote({} as Tx, user, {
		clientId: 'person',
		type: 'shift',
		prompt: 'Brushed teeth.'
	});
	expect(result.goalReferences).toEqual([{ goalId: 'active', evidence: 'Brushed teeth.' }]);
	expect(JSON.parse(f.request.mock.calls[0][0].data.messages[0].content).activeGoals).toEqual([
		{ id: 'active', text: 'Brush teeth', area: 'Daily living' }
	]);
});
it('checks person access before any refinement request', async () => {
	f.person.mockResolvedValue(null);
	await expect(
		editSection({} as Tx, user, {
			clientId: 'other',
			section: 'meals',
			current: '',
			input: 'Ate lunch.'
		})
	).rejects.toThrow('That person is not in your homes');
	expect(f.request).not.toHaveBeenCalled();
	expect(f.record).not.toHaveBeenCalled();
});
it('returns an explicit proposed revision and applies the edit rate limit', async () => {
	f.request.mockResolvedValue({
		data: { content: [{ type: 'text', text: '{"text":"Ate lunch and drank water."}' }] }
	});
	const result = await editSection({} as Tx, user, {
		clientId: 'person',
		section: 'meals',
		current: 'Ate lunch.',
		input: 'Drank water.'
	});
	expect(result).toEqual({ text: 'Ate lunch and drank water.', fallback: false });
	expect(f.record).toHaveBeenCalledWith({}, 'agency', 'profile', 'edit');
	f.counts.mockResolvedValue(
		Array.from({ length: 60 }, () => ({ profileId: 'profile', meta: { task: 'edit' } }))
	);
	await expect(
		editSection({} as Tx, user, {
			clientId: 'person',
			section: 'meals',
			current: '',
			input: 'Test.'
		})
	).rejects.toBeInstanceOf(LomiRateLimitError);
	expect(f.request).toHaveBeenCalledTimes(1);
});
it('retains the exact observations in a safe fallback when editing fails', async () => {
	f.request.mockRejectedValue(new Error('private provider payload'));
	expect(
		await editSection({} as Tx, user, {
			clientId: 'person',
			section: 'meals',
			current: 'Ate lunch.',
			input: 'Drank water.'
		})
	).toEqual({ text: 'Ate lunch. Drank water.', fallback: true });
});
it('rejects unknown or duplicate routed sections and never alters goal outcomes', async () => {
	f.request.mockResolvedValue({
		data: {
			content: [
				{
					type: 'text',
					text: JSON.stringify({ updates: [{ section: 'goal_scores', text: 'Independent' }] })
				}
			]
		}
	});
	const result = await routeObservations({} as Tx, user, {
		clientId: 'person',
		message: 'Ate lunch.',
		current: { activities: 'Walked.', meals: 'Ate breakfast.', mood: '', health: '' }
	});
	expect(result).toEqual({
		updates: [{ section: 'meals', text: 'Ate breakfast. Ate lunch.' }],
		fallback: true
	});
	expect(f.record).toHaveBeenCalledWith({}, 'agency', 'profile', 'route');
});
it('uses the fast model for routed suggestions and validates replacements', async () => {
	vi.stubEnv('LOMI_FAST_MODEL', 'fixture-fast');
	f.request.mockResolvedValue({
		data: {
			content: [
				{
					type: 'text',
					text: '{"updates":[{"section":"meals","text":"Ate breakfast and lunch."}]}'
				}
			]
		}
	});
	const result = await routeObservations({} as Tx, user, {
		clientId: 'person',
		message: 'Ate lunch.',
		current: { activities: '', meals: 'Ate breakfast.', mood: '', health: '' }
	});
	expect(result.fallback).toBe(false);
	expect(f.request.mock.calls[0][0].url).toContain('fixture-fast');
});
it('uses local suggestions without transmitting or reserving calls when no provider is configured', async () => {
	vi.stubEnv('LOMI_MODEL', '');
	expect(
		(
			await editSection({} as Tx, user, {
				clientId: 'person',
				section: 'meals',
				current: 'Ate lunch.',
				input: 'Drank water.'
			})
		).fallback
	).toBe(true);
	expect(f.request).not.toHaveBeenCalled();
	expect(f.record).not.toHaveBeenCalled();
});

function configureGemini() {
	vi.stubEnv('LOMI_PROVIDER', 'gemini');
	vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'demo-guad');
	vi.stubEnv('FIREBASE_AUTH_EMULATOR_HOST', '127.0.0.1:9099');
	vi.stubEnv('GEMINI_API_KEY', 'synthetic-test-key');
	vi.stubEnv('LOMI_GEMINI_MODEL', 'gemini-fixture');
	const request = vi.fn();
	vi.stubGlobal('fetch', request);
	return request;
}
const geminiReply = (value: unknown, finishReason = 'STOP') => ({
	ok: true,
	json: async () => ({
		candidates: [{ finishReason, content: { parts: [{ text: JSON.stringify(value) }] } }]
	})
});
it('uses Gemini for an opted-in synthetic app draft with an explicit top-level schema', async () => {
	const request = configureGemini();
	request.mockResolvedValue(
		geminiReply({ activities: '', meals: 'Ate lunch.', mood: '', health: '', goalReferences: [] })
	);
	const result = await draftNote({} as Tx, user, {
		clientId: 'person',
		type: 'shift',
		prompt: 'Ate lunch.'
	});
	expect(result.fallback).toBe(false);
	expect(result.content.meals).toBe('Ate lunch.');
	expect(request).toHaveBeenCalledTimes(1);
	const [url, options] = request.mock.calls[0];
	expect(url).not.toContain('synthetic-test-key');
	expect(options.headers['x-goog-api-key']).toBe('synthetic-test-key');
	const body = JSON.parse(options.body);
	expect(body.generationConfig.responseJsonSchema.properties.meals.type).toBe('string');
	expect(body.generationConfig.responseJsonSchema.properties).not.toHaveProperty('sections');
	expect(body.generationConfig.responseJsonSchema.required).toContain('goalReferences');
	expect(f.request).not.toHaveBeenCalled();
	expect(f.record).toHaveBeenCalledWith({}, 'agency', 'profile', 'draft');
});
it('keeps Gemini disabled outside a loopback Auth-emulator demo and never falls through to Vertex', async () => {
	const request = configureGemini();
	for (const [key, bad, good] of [
		['GOOGLE_CLOUD_PROJECT', 'real-project', 'demo-guad'],
		['FIREBASE_AUTH_EMULATOR_HOST', 'remote.example:9099', '127.0.0.1:9099'],
		['LOMI_GEMINI_MODEL', '', 'gemini-fixture'],
		['GUAD_E2E', '1', '']
	]) {
		vi.stubEnv(key, bad);
		expect(lomiCapabilities().draft).toBe(false);
		const result = await draftNote({} as Tx, user, {
			clientId: 'person',
			type: 'shift',
			prompt: 'Ate lunch.'
		});
		expect(result.fallback).toBe(true);
		vi.stubEnv(key, good);
	}
	expect(request).not.toHaveBeenCalled();
	expect(f.request).not.toHaveBeenCalled();
	expect(f.record).not.toHaveBeenCalled();
});
it('rejects nested, empty and truncated Gemini drafts and preserves original observations', async () => {
	const request = configureGemini();
	for (const reply of [
		geminiReply({ sections: { activities: '', meals: 'Ate lunch.', mood: '', health: '' } }),
		geminiReply({ activities: '', meals: '', mood: '', health: '', goalReferences: [] }),
		geminiReply({ activities: '', meals: 'Ate lunch.', mood: '', health: '' }, 'MAX_TOKENS')
	]) {
		request.mockResolvedValue(reply);
		const result = await draftNote({} as Tx, user, {
			clientId: 'person',
			type: 'shift',
			prompt: 'Ate lunch.'
		});
		expect(result.fallback).toBe(true);
		expect(result.content.meals).toBe('Ate lunch.');
	}
});
it('returns a labeled fallback on Gemini quota failure without retries or upstream errors', async () => {
	const request = configureGemini();
	request.mockResolvedValue({
		ok: false,
		status: 429,
		json: vi.fn(() => {
			throw new Error('private payload');
		})
	});
	const result = await draftNote({} as Tx, user, {
		clientId: 'person',
		type: 'shift',
		prompt: 'Ate lunch.'
	});
	expect(result.fallback).toBe(true);
	expect(request).toHaveBeenCalledTimes(1);
	expect(JSON.stringify(result)).not.toContain('private payload');
});
it('checks person access before transmitting any Gemini observations', async () => {
	const request = configureGemini();
	f.person.mockResolvedValue(null);
	await expect(
		draftNote({} as Tx, user, { clientId: 'other', type: 'shift', prompt: 'Ate lunch.' })
	).rejects.toThrow('That person is not in your homes');
	expect(request).not.toHaveBeenCalled();
});
it('uses the same Gemini transport for proposed edits and routed follow-ups', async () => {
	const request = configureGemini();
	request.mockResolvedValueOnce(geminiReply({ text: 'Ate lunch and drank water.' }));
	const edit = await editSection({} as Tx, user, {
		clientId: 'person',
		section: 'meals',
		current: 'Ate lunch.',
		input: 'Drank water.'
	});
	expect(edit).toEqual({ text: 'Ate lunch and drank water.', fallback: false });
	request.mockResolvedValueOnce(
		geminiReply({ updates: [{ section: 'meals', text: 'Ate lunch and drank water.' }] })
	);
	const route = await routeObservations({} as Tx, user, {
		clientId: 'person',
		message: 'Drank water.',
		current: { activities: '', meals: 'Ate lunch.', mood: '', health: '' }
	});
	expect(route.fallback).toBe(false);
	expect(
		JSON.parse(request.mock.calls[0][1].body).generationConfig.responseJsonSchema.properties
	).toHaveProperty('text');
	expect(
		JSON.parse(request.mock.calls[1][1].body).generationConfig.responseJsonSchema.properties
	).toHaveProperty('updates');
});
