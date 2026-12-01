import { expect, test } from '@playwright/test';
import { envelope, onboard, pasteScan } from './helpers';

test('a reply code that arrives from outside the pairing screen needs confirmation before a contact exists', async ({ browser }) => {
	const a = await (await browser.newContext()).newPage();
	const b = await (await browser.newContext()).newPage();
	await onboard(a, 'Alice');
	await onboard(b, 'Bob');

	// Alice hands out her code and leaves the pairing screen.
	await a.getByTestId('add-contact').click();
	const offer = await envelope(a);
	await a.getByRole('link', { name: /Zurück|Back/ }).click();

	// Bob answers it.
	await b.getByTestId('add-contact').click();
	await b.getByTestId('both-scan').click();
	await pasteScan(b, offer);
	await b.getByTestId('confirm').waitFor();
	await b.getByRole('button', { name: /^Hinzufügen$|^Add$/ }).click();
	const answer = await envelope(b);

	// The reply reaches Alice through the inbox (same path as another app sharing text to us).
	const importAnswer = async () => {
		await a.getByTestId('home-import').click();
		await a.getByTestId('inbox-paste').click();
		await a.getByTestId('inbox-field').fill(answer);
		await a.getByTestId('inbox-submit').click();
		await expect(a).toHaveURL(/\/contacts\/add/);
		await expect(a.getByTestId('confirm-answer')).toContainText('Bob');
	};
	await importAnswer();

	// Declining stores nothing.
	await a.getByTestId('confirm-answer').getByRole('button', { name: /Abbrechen|Cancel/ }).click();
	await a.getByRole('link', { name: /Zurück|Back/ }).click();
	await expect(a.getByTestId('contact-list')).toHaveCount(0);

	// Confirming adds the contact.
	await importAnswer();
	await a.getByTestId('confirm-answer-yes').click();
	await a.getByTestId('done').waitFor();
	await a.getByRole('link', { name: /Zurück|Back/ }).click();
	await expect(a.getByTestId('contact-list').getByRole('link', { name: /Bob/ })).toBeVisible();
});
