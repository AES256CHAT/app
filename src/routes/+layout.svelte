<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import favicon from '$lib/assets/favicon.svg';
	import { vaultState } from '$lib/vault/vault.svelte';
	import { t } from '$lib/i18n/index.svelte';
	import { toast } from '$lib/store/toast.svelte';
	import { inbox } from '$lib/store/inbox.svelte';
	import { messages } from '$lib/store/messages.svelte';
	import { registerNativeHandlers } from '$lib/native/platform';
	import { takeClipboardEnvelope } from '$lib/transport/clipwatch';

	let { children } = $props();

	// An envelope copied in the messenger is picked up when the app comes to the front. Quiet on
	// purpose: anything that is not a fresh envelope for one of our contacts is simply ignored.
	let clipBusy = false;
	async function checkClipboard() {
		if (clipBusy || vaultState.status !== 'unlocked' || document.visibilityState !== 'visible') return;
		// Do not pull the user out of the pairing flow; the clip is still there afterwards.
		if (page.url.pathname.startsWith('/contacts/add')) return;
		clipBusy = true;
		try {
			const text = await takeClipboardEnvelope();
			if (!text) return;
			// `text` holds message envelopes only (contact codes and live-link signalling are filtered
			// out before this point), so nothing but 'message' or 'partial' is expected here.
			const r = await inbox.importText(text);
			if (r.type === 'message') {
				const chat = `/chat/${r.contact.id}`;
				toast.show(t('inboxReceived', { name: r.contact.name }));
				if (page.url.pathname === chat) messages.markRead(r.contact.id);
				else goto(chat);
			} else if (r.type === 'partial') toast.show(t('scanProgress', { have: r.have, total: r.total }));
			else if (r.type === 'handshake') inbox.takeHandoff();
			else if (r.type === 'legacy') inbox.takeLegacyHandoff();
		} catch {
			/* never let a clipboard oddity surface as an error */
		} finally {
			clipBusy = false;
		}
	}

	$effect(() => {
		// Also right after unlocking: the copy usually happened while the app was locked.
		if (vaultState.status === 'unlocked') setTimeout(checkClipboard, 400);
	});

	onMount(async () => {
		vaultState.start();
		// Window focus is what Android requires for clipboard access; visibility alone is too early.
		window.addEventListener('focus', () => setTimeout(checkClipboard, 250));
		document.addEventListener('visibilitychange', () => setTimeout(checkClipboard, 400));
		registerNativeHandlers(
			(bytes, name) => {
				inbox.pendingFile = new File([bytes as BlobPart], name);
				goto('/', { replaceState: true });
			},
			(text) => {
				inbox.pendingShare = text;
				goto('/', { replaceState: true });
			}
		);
		try {
			const { registerSW } = await import('virtual:pwa-register');
			registerSW({ immediate: true });
		} catch {
			/* no service worker in this environment */
		}
	});

	// Route guard: no vault → onboarding, locked → lock screen, otherwise keep the user out of both.
	$effect(() => {
		const s = vaultState.status;
		const p = page.url.pathname;
		if (s === 'none' && p !== '/onboarding' && p !== '/restore') goto('/onboarding', { replaceState: true });
		else if (s === 'locked' && p !== '/lock') goto('/lock', { replaceState: true });
		else if (s === 'unlocked' && (p === '/lock' || p === '/onboarding' || p === '/restore')) goto('/', { replaceState: true });
	});
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>{t('appName')}</title>
</svelte:head>

<div id="app" class="mx-auto flex min-h-full max-w-xl flex-col">
	{#if vaultState.status === 'loading'}
		<div class="flex flex-1 items-center justify-center text-muted">…</div>
	{:else}
		{@render children()}
	{/if}
</div>

{#if toast.text}
	<div class="bg-surface-2 border-border fixed top-16 left-1/2 z-50 max-w-[90vw] -translate-x-1/2 rounded-xl border px-4 py-2 text-center text-sm shadow-lg" role="status">
		{toast.text}
	</div>
{/if}

{#if vaultState.lockWarning !== null}
	<div
		class="bg-warn fixed inset-x-0 top-0 z-50 flex items-center justify-between px-4 py-2 text-sm font-medium text-black"
		role="status"
	>
		<span>{t('lockSoon', { s: vaultState.lockWarning })}</span>
		<button class="underline" onclick={() => vaultState.lock()}>{t('lockNow')}</button>
	</div>
{/if}
