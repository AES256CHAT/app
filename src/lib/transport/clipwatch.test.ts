import { describe, expect, it } from 'vitest';
import { PREFIX } from '$lib/crypto/envelope';
import { messageTokens, pickEnvelope } from './clipwatch';

describe('pickEnvelope', () => {
	it('recognises a message envelope, also inside surrounding chat text', () => {
		const text = `${PREFIX.msg}abcDEF-_123`;
		expect(pickEnvelope(text, '', '')).toBe(text);
		expect(pickEnvelope(`Alice, 10:31\n${text}\n`, '', '')).not.toBeNull();
	});

	it('never picks up contact codes or live-link signalling: those stay deliberate', () => {
		for (const kind of ['offer', 'answer', 'conn', 'file'] as const) {
			expect(pickEnvelope(`${PREFIX[kind]}abcDEF-_123`, '', ''), kind).toBeNull();
		}
	});

	it('uses the same marker the parser and the Android plugin use', () => {
		// "🛡️MSG:" in MessengerPlugin.java
		expect(PREFIX.msg).toBe('\u{1F6E1}️MSG:');
		// Without the variation selector the parser would not accept it either: do not claim it.
		expect(pickEnvelope('\u{1F6E1}MSG:abc', '', '')).toBeNull();
	});

	it('ignores ordinary clipboard content and legacy password envelopes', () => {
		for (const text of ['', 'hello', 'MSG:abc', '🛡️ nice shield', '🛡️QR-ENC:abc', '🔐QR:abc', '🔒ENC:abc']) {
			expect(pickEnvelope(text, '', ''), text).toBeNull();
		}
		expect(pickEnvelope(null, '', '')).toBeNull();
	});

	it('skips our own outgoing copy and the envelope handled last time', () => {
		const env = '🛡️MSG:abc';
		expect(pickEnvelope(env, '', env)).toBeNull();
		expect(pickEnvelope(env, env, '')).toBeNull();
		expect(pickEnvelope(env, '🛡️MSG:other', '🛡️MSG:mine')).toBe(env);
	});

	it('passes on only the message envelopes of a mixed clip', () => {
		const clip = `${PREFIX.offer}AAAA hello\n${PREFIX.msg}one ${PREFIX.conn}BBBB\n🔐QR:legacy ${PREFIX.msg}g1d2e3.1.2:two`;
		expect(messageTokens(clip)).toBe(`${PREFIX.msg}one\n${PREFIX.msg}g1d2e3.1.2:two`);
	});

	it('refuses absurdly large clipboard content', () => {
		expect(pickEnvelope('🛡️MSG:' + 'a'.repeat(200_001), '', '')).toBeNull();
	});
});
