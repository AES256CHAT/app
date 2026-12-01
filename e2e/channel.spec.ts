import { expect, test } from '@playwright/test';
import { connect, importInChat, onboard } from './helpers';

test('browser: a delivery channel opens the contact chat, the envelope travels by clipboard and never in the URL', async ({ browser }) => {
	const ctxA = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
	const ctxB = await browser.newContext();
	const a = await ctxA.newPage();
	const b = await ctxB.newPage();
	await onboard(a, 'Alice');
	await onboard(b, 'Bob');
	await connect(a, b);
	// The messenger's site is never contacted for real.
	await ctxA.route(/^https:\/\/(t\.me|wa\.me|threema\.id)\//, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>stub</title>' }));

	await a.getByTestId('contact-list').getByRole('link', { name: /Bob/ }).click();
	await a.getByTestId('channel-tip').click();
	await expect(a).toHaveURL(/\/contacts\//);

	// A handle that cannot be a Telegram username is refused, nothing is saved.
	await a.getByTestId('channel-app').selectOption('telegram');
	await a.getByTestId('channel-handle').fill('not valid!');
	await a.getByTestId('channel-save').click();
	await expect(a.getByRole('alert')).toBeVisible();

	await a.getByTestId('channel-handle').fill('@bob_example');
	await a.getByTestId('channel-save').click();
	await expect(a.getByTestId('channel-handle')).toHaveValue('bob_example');

	await a.getByRole('link', { name: /Zurück|Back/ }).click();
	await a.getByTestId('contact-list').getByRole('link', { name: /Bob/ }).click();
	await expect(a.getByTestId('channel-tip')).toHaveCount(0);

	// Sending alone opens nothing in a browser: the envelope is copied as before.
	const requested: string[] = [];
	ctxA.on('request', (r) => requested.push(r.url()));
	await a.getByTestId('composer').fill('Hallo über Telegram');
	await a.getByTestId('send').click();
	await expect(a.getByTestId('msg-out').last()).toContainText('Hallo über Telegram');
	await a.waitForTimeout(300);
	expect(ctxA.pages().length).toBe(1);

	// The explicit button copies the envelope and opens the chat — handle only, no envelope.
	const popup = ctxA.waitForEvent('page');
	await a.getByTestId('msg-channel').click();
	const opened = await popup;
	await opened.waitForLoadState();
	expect(opened.url()).toBe('https://t.me/bob_example');
	const envelope = await a.evaluate(() => navigator.clipboard.readText());
	expect(envelope.startsWith('🛡️MSG:')).toBe(true);
	expect(requested.filter((u) => !u.startsWith('http://127.0.0.1:4173/'))).toEqual(['https://t.me/bob_example']);
	expect(requested.some((u) => u.includes('MSG') || u.includes(encodeURIComponent('🛡️')))).toBe(false);
	// The app itself stays where it was, unlocked.
	await expect(a).toHaveURL(/\/chat\//);

	// What arrived in the link is a complete, decryptable envelope.
	await b.getByTestId('contact-list').getByRole('link', { name: /Alice/ }).click();
	await importInChat(b, envelope);
	await expect(b.getByTestId('msg-in').last()).toContainText('Hallo über Telegram');
});

test('an envelope copied elsewhere is picked up when the app gets focus', async ({ browser }) => {
	const ctxA = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
	const ctxB = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
	const a = await ctxA.newPage();
	const b = await ctxB.newPage();
	await onboard(a, 'Alice');
	await onboard(b, 'Bob');
	await connect(a, b);

	await a.getByTestId('contact-list').getByRole('link', { name: /Bob/ }).click();
	await a.getByTestId('composer').fill('Aus der Zwischenablage');
	await a.getByTestId('send').click();
	await expect(a.getByTestId('msg-out').last()).toContainText('Aus der Zwischenablage');
	const envelope = await a.evaluate(() => navigator.clipboard.readText());

	// A's own copy is not re-imported on A.
	await a.evaluate(() => window.dispatchEvent(new Event('focus')));
	await a.waitForTimeout(800);
	await expect(a.getByTestId('msg-in')).toHaveCount(0);

	// Ordinary clipboard content is ignored on B …
	await b.evaluate(() => navigator.clipboard.writeText('just some text'));
	await b.evaluate(() => window.dispatchEvent(new Event('focus')));
	await b.waitForTimeout(800);
	await expect(b).not.toHaveURL(/\/chat\//);

	// … the envelope is imported and opens the chat.
	await b.evaluate((t) => navigator.clipboard.writeText(t), envelope);
	await b.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect(b).toHaveURL(/\/chat\//);
	await expect(b.getByTestId('msg-in').last()).toContainText('Aus der Zwischenablage');

	// Switched off in the settings: nothing is read any more.
	await a.getByRole('link', { name: /Zurück|Back/ }).click();
	await b.getByTestId('composer').fill('Antwort');
	await b.getByTestId('send').click();
	await expect(b.getByTestId('msg-out').last()).toContainText('Antwort');
	const reply = await b.evaluate(() => navigator.clipboard.readText());
	await a.getByRole('link', { name: /Einstellungen|Settings/ }).click();
	await a.getByTestId('clipwatch-toggle').uncheck();
	await a.getByRole('link', { name: /Zurück|Back/ }).click();
	await a.evaluate((t) => navigator.clipboard.writeText(t), reply);
	await a.evaluate(() => window.dispatchEvent(new Event('focus')));
	await a.waitForTimeout(800);
	await expect(a).not.toHaveURL(/\/chat\//);
});
