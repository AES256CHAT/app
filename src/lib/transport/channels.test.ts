import { describe, expect, it } from 'vitest';
import {
	CHANNELS,
	CHANNEL_APPS,
	MAX_LINK_TEXT,
	isWebChatLink,
	nativeChatLink,
	normalizeHandle,
	planDelivery,
	sanitizeChannel,
	webChatLink,
	type Channel
} from './channels';

const ENV = '🛡️MSG:abcDEF-_123';
// Mirrors the three link patterns in MessengerPlugin.java.
const TEXT = "[A-Za-z0-9%._~!*'()-]+";
const NATIVE_LINKS = [
	new RegExp(`^tg://resolve\\?domain=[A-Za-z][A-Za-z0-9_]{3,31}&text=${TEXT}$`),
	new RegExp(`^https://wa\\.me/[1-9][0-9]{6,14}\\?text=${TEXT}$`),
	new RegExp(`^https://threema\\.id/[A-Z0-9*][A-Z0-9]{7}\\?text=${TEXT}$`)
];

describe('normalizeHandle', () => {
	it('accepts the usual ways a Telegram username is written', () => {
		expect(normalizeHandle('telegram', '@alice_01')).toBe('alice_01');
		expect(normalizeHandle('telegram', 'https://t.me/alice_01')).toBe('alice_01');
		expect(normalizeHandle('telegram', 't.me/alice_01?start=1')).toBe('alice_01');
		expect(normalizeHandle('telegram', '  alice_01 ')).toBe('alice_01');
	});

	it('rejects what cannot be a Telegram username', () => {
		for (const bad of ['abc', '1alice', 'al ice', 'alice&text=x', 'alice/../x', 'a'.repeat(33)]) {
			expect(normalizeHandle('telegram', bad), bad).toBeNull();
		}
	});

	it('reduces a phone number to international digits', () => {
		expect(normalizeHandle('whatsapp', '+41 79 123 45 67')).toBe('41791234567');
		expect(normalizeHandle('whatsapp', '0041 (79) 123-45-67')).toBe('41791234567');
	});

	it('refuses national or malformed phone numbers', () => {
		for (const bad of ['079 123 45 67', '12345', '+41 79 abc', '4179123456712345678']) {
			expect(normalizeHandle('whatsapp', bad), bad).toBeNull();
		}
	});

	it('normalises Threema IDs', () => {
		expect(normalizeHandle('threema', 'abcd1234')).toBe('ABCD1234');
		expect(normalizeHandle('threema', 'https://threema.id/ABCD1234')).toBe('ABCD1234');
		expect(normalizeHandle('threema', '*COMPANY')).toBe('*COMPANY');
		expect(normalizeHandle('threema', 'ABC123')).toBeNull();
	});

	it('treats empty input as "no handle" and Signal as handle-less', () => {
		expect(normalizeHandle('telegram', '  ')).toBe('');
		expect(normalizeHandle('signal', '')).toBe('');
		expect(normalizeHandle('signal', '+41791234567')).toBeNull();
	});
});

describe('sanitizeChannel (stored data, e.g. from a backup)', () => {
	it('keeps a well-formed channel', () => {
		expect(sanitizeChannel({ app: 'telegram', handle: 'alice_01' })).toEqual({ app: 'telegram', handle: 'alice_01' });
		expect(sanitizeChannel({ app: 'signal' })).toEqual({ app: 'signal' });
	});

	it('drops unknown apps and anything that is not a channel', () => {
		for (const v of [null, undefined, 'telegram', 42, {}, { app: 'icq' }, { app: 'constructor' }, { handle: 'x' }]) {
			expect(sanitizeChannel(v), JSON.stringify(v)).toBeUndefined();
		}
	});

	it('drops a handle that is not in normal form instead of trusting it', () => {
		const bad = ['evilbot?start=x&', 'a&domain=attacker_bot&start=p', '@alice_01', 'alice/../x', 42, { toString: () => 'alice_01' }];
		for (const handle of bad) expect(sanitizeChannel({ app: 'telegram', handle }), String(handle)).toEqual({ app: 'telegram' });
		expect(sanitizeChannel({ app: 'whatsapp', handle: '41791234567?text=x' })).toEqual({ app: 'whatsapp' });
		expect(sanitizeChannel({ app: 'signal', handle: '41791234567' })).toEqual({ app: 'signal' });
	});
});

describe('links', () => {
	it('Android: documented direct-chat links carrying the envelope', () => {
		const q = encodeURIComponent(ENV);
		expect(nativeChatLink({ app: 'telegram', handle: 'alice_01' }, ENV)).toBe(`tg://resolve?domain=alice_01&text=${q}`);
		expect(nativeChatLink({ app: 'whatsapp', handle: '41791234567' }, ENV)).toBe(`https://wa.me/41791234567?text=${q}`);
		expect(nativeChatLink({ app: 'threema', handle: 'ABCD1234' }, ENV)).toBe(`https://threema.id/ABCD1234?text=${q}`);
	});

	it('browser: links open the chat and never carry the envelope', () => {
		expect(webChatLink({ app: 'telegram', handle: 'alice_01' })).toBe('https://t.me/alice_01');
		expect(webChatLink({ app: 'whatsapp', handle: '41791234567' })).toBe('https://wa.me/41791234567');
		expect(webChatLink({ app: 'threema', handle: 'ABCD1234' })).toBe('https://threema.id/ABCD1234');
		for (const app of CHANNEL_APPS) {
			const plan = planDelivery({ app, handle: app === 'whatsapp' ? '41791234567' : app === 'threema' ? 'ABCD1234' : 'alice_01' }, [ENV], false);
			expect(JSON.stringify(plan)).not.toContain('MSG');
			if (plan.kind === 'web-link') expect(isWebChatLink(plan.url), plan.url).toBe(true);
		}
	});

	it('has no link without a handle, and none at all for Signal', () => {
		expect(nativeChatLink({ app: 'telegram' }, ENV)).toBeNull();
		expect(webChatLink({ app: 'telegram' })).toBeNull();
		expect(nativeChatLink({ app: 'signal', handle: 'x' }, ENV)).toBeNull();
		expect(webChatLink({ app: 'signal', handle: 'x' })).toBeNull();
	});

	it('keeps the envelope intact through URL encoding', () => {
		const tricky = '🛡️MSG:a&text=b#c d+e';
		const url = nativeChatLink({ app: 'whatsapp', handle: '41791234567' }, tricky)!;
		expect(new URL(url).searchParams.get('text')).toBe(tricky);
	});

	it('a manipulated handle cannot redirect or add parameters', () => {
		const evil: Channel[] = [
			{ app: 'telegram', handle: 'evilbot?start=x&' },
			{ app: 'telegram', handle: 'a&domain=attacker_bot&start=p' },
			{ app: 'telegram', handle: 'proxy?server=1.2.3.4' },
			{ app: 'whatsapp', handle: '41791234567/../x' },
			{ app: 'threema', handle: 'ABCD1234?x=1' }
		];
		for (const ch of evil) {
			expect(nativeChatLink(ch, ENV), ch.handle).toBeNull();
			expect(webChatLink(ch), ch.handle).toBeNull();
			expect(planDelivery(ch, [ENV], true)).toEqual({ kind: 'intent', packages: CHANNELS[ch.app].packages });
			expect(planDelivery(ch, [ENV], false)).toEqual({ kind: 'share' });
		}
	});

	it('every Android link matches one of the patterns the plugin accepts', () => {
		const channels: Channel[] = [
			{ app: 'telegram', handle: 'alice_01' },
			{ app: 'whatsapp', handle: '41791234567' },
			{ app: 'threema', handle: '*COMPANY' }
		];
		const texts = [ENV, '🛡️MSG:Ab3_-x.12.3:' + 'A'.repeat(3000), "🛡️MSG:a&b=c#d e+f!*'()~"];
		for (const ch of channels) {
			for (const text of texts) {
				const url = nativeChatLink(ch, text)!;
				expect(NATIVE_LINKS.some((re) => re.test(url)), url.slice(0, 80)).toBe(true);
			}
		}
	});

	it('isWebChatLink refuses anything but a bare chat link on a known host', () => {
		for (const bad of ['http://t.me/a_b_c', 'https://t.me.evil.example/a', 'https://evil.example/t.me/a', 'https://t.me/a?text=x', 'https://x@t.me/a', 'https://t.me:8443/a', 'tg://resolve?domain=a', 'javascript:alert(1)', 'nope']) {
			expect(isWebChatLink(bad), bad).toBe(false);
		}
	});
});

describe('planDelivery', () => {
	it('falls back to plain sharing without a channel', () => {
		expect(planDelivery(undefined, [ENV], true)).toEqual({ kind: 'share' });
		expect(planDelivery({ app: 'nope' as never }, [ENV], true)).toEqual({ kind: 'share' });
	});

	it('Android: direct link when a handle is known, else the app’s own chat picker', () => {
		const p = planDelivery({ app: 'telegram', handle: 'alice_01' }, [ENV], true);
		expect(p.kind).toBe('intent');
		if (p.kind === 'intent') {
			expect(p.packages).toEqual(CHANNELS.telegram.packages);
			expect(p.url).toMatch(/^tg:\/\/resolve\?domain=alice_01&text=/);
		}
		expect(planDelivery({ app: 'telegram' }, [ENV], true)).toEqual({ kind: 'intent', packages: CHANNELS.telegram.packages });
		expect(planDelivery({ app: 'signal' }, [ENV], true)).toEqual({ kind: 'intent', packages: CHANNELS.signal.packages });
	});

	it('Android: multi-part or oversized envelopes go through the share screen, not a link', () => {
		const ch = { app: 'telegram' as const, handle: 'alice_01' };
		expect(planDelivery(ch, [ENV, ENV], true)).toEqual({ kind: 'intent', packages: CHANNELS.telegram.packages });
		expect(planDelivery(ch, ['x'.repeat(MAX_LINK_TEXT + 1)], true)).toEqual({ kind: 'intent', packages: CHANNELS.telegram.packages });
	});

	it('browser: a chat link needs a handle; otherwise nothing changes', () => {
		expect(planDelivery({ app: 'telegram', handle: 'alice_01' }, [ENV, ENV], false)).toEqual({ kind: 'web-link', url: 'https://t.me/alice_01' });
		expect(planDelivery({ app: 'whatsapp' }, [ENV], false)).toEqual({ kind: 'share' });
		expect(planDelivery({ app: 'signal' }, [ENV], false)).toEqual({ kind: 'share' });
	});
});
