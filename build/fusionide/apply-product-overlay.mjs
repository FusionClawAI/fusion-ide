/*---------------------------------------------------------------------------------------------
 *  Copyright (c) FusionClaw. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Rewrite product.json into FusionIDE's identity, deterministically.
 *
 * Run after every upstream rebase (`node build/fusionide/apply-product-overlay.mjs`).
 * Upstream keeps adding product configuration — 1.131 introduced an in-tree
 * Copilot integration, a Microsoft voice WebSocket, and a telemetry app name —
 * so a hand-edited product.json silently reacquires whatever the next merge
 * brings. This script is the single definition of what FusionIDE ships, and
 * `--check` fails the build if anything forbidden came back.
 *
 * It is a MERGE, not a replacement: upstream owns structural keys the build
 * reads (win32 identifiers, artifact feeds, extension policy), and dropping
 * them breaks packaging in ways that surface late.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PRODUCT = join(ROOT, 'product.json');

/**
 * Keys FusionIDE must never ship (checked recursively and case-insensitively).
 *
 * - Copilot: `trustedExtensionAuthAccess` grants Copilot Chat silent GitHub auth — a
 *   Microsoft product integration, not Code - OSS. `defaultChatAgent` is NOT stripped: the
 *   agent-enabled workbench reads it at startup and crashes to a blank screen when it is
 *   absent, so IDENTITY ships a SANITIZED one (FusionClaw's own fusionide-bridge ids, every
 *   GitHub entitlement/token/documentation URL blanked to an empty string).
 * - Telemetry and remote services: no ingestion key, no update server, no
 *   experiment or NLS service, and no Microsoft voice endpoint.
 * The built-in extension lists are handled separately, in IDENTITY: they are
 * set to empty arrays rather than deleted. The entries are fetched from whatever
 * gallery product.json configures (build/lib/builtInExtensions.ts), so with an
 * Open VSX gallery the build would ask Open VSX for Microsoft-published
 * extensions. Upstream also iterates builtInExtensionsEnabledWithAutoUpdates
 * without a fallback at runtime, so both keys must remain present. Empty ships
 * nothing and enables no automatic updates.
 */
export const FORBIDDEN_KEYS = [
	'aiConfig',
	'enableTelemetry',
	'agentsTelemetryAppName',
	'updateUrl',
	'downloadUrl',
	'experimentsUrl',
	'nlsBaseUrl',
	'cacheUrl',
	'trustedExtensionAuthAccess',
	'voiceWsUrl',
	'sessionsWindowAllowedExtensions',
	'onboardingKeymaps',
	'onboardingThemes',
	'tunnelApplicationName',
	'webviewContentExternalBaseUrlTemplate',
	'webBuiltInExtensions',
];

const FORBIDDEN_KEYS_LOWER = new Set(FORBIDDEN_KEYS.map(key => key.toLowerCase()));

/** Any gallery or CDN host outside Open VSX is a Terms-of-Use violation for a fork. */
export const FORBIDDEN_SUBSTRINGS = ['marketplace.visualstudio.com', 'vscode-unpkg.net', 'vscode-cdn.net'];

const OPEN_VSX_HOST = 'open-vsx.org';
export const ALLOWED_GALLERY_HOSTS = [OPEN_VSX_HOST, 'raw.githubusercontent.com'];
const REQUIRED_OPEN_VSX_GALLERY_KEYS = ['serviceUrl', 'itemUrl'];

export const BRIDGE_EXTENSION_ID = 'fusionclaw.fusionide-bridge';
export const ALLOWED_API_PROPOSALS = [
	'defaultChatParticipant',
	'chatParticipantPrivate',
	'chatParticipantAdditions',
	'chatProvider',
];
const BRIDGE_ONLY_PROPOSALS = new Set(['chatParticipantPrivate', 'chatParticipantAdditions', 'chatProvider']);
const FUSIONCLAW_EXTENSION_PREFIX = 'fusionclaw.';

export const IDENTITY = {
	// Empty, not absent: gulpfile.reh.ts reads this key without a fallback.
	builtInExtensions: [],
	// Empty, not absent: extension scanning iterates this key without a fallback.
	builtInExtensionsEnabledWithAutoUpdates: [],
	nameShort: 'FusionIDE',
	nameLong: 'FusionIDE by FusionClaw',
	applicationName: 'fusionide',
	dataFolderName: '.fusionide',
	serverApplicationName: 'fusionide-server',
	serverDataFolderName: '.fusionide-server',
	urlProtocol: 'fusionide',
	quality: 'stable',
	configurationDefaults: {
		'workbench.startupEditor': 'none',
		'workbench.welcomePage.walkthroughs.openOnInstall': false,
		'workbench.welcomePage.walkthroughs.showBuiltIn': false,
		'workbench.welcomePage.experimentalOnboarding': false,
		'workbench.tips.enabled': false,
	},
	licenseName: 'MIT',
	licenseUrl: 'https://github.com/FusionClawAI/fusion-ide/blob/fc/main/LICENSE.txt',
	serverLicenseUrl: 'https://github.com/FusionClawAI/fusion-ide/blob/fc/main/LICENSE.txt',
	reportIssueUrl: 'https://github.com/FusionClawAI/fusion-ide/issues/new',
	requestFeatureUrl: 'https://github.com/FusionClawAI/fusion-ide/issues/new',
	documentationUrl: 'https://fusionclaw.ai/docs',
	win32DirName: 'FusionIDE',
	win32NameVersion: 'FusionIDE',
	win32RegValueName: 'FusionIDE',
	win32AppUserModelId: 'FusionClaw.FusionIDE',
	win32ShellNameShort: 'FusionIDE',
	darwinBundleIdentifier: 'ai.fusionclaw.fusionide',
	linuxIconName: 'fusionide',
	// The server accepts its own terms silently; there is no Microsoft licence
	// prompt to answer because this is not a Microsoft product.
	serverGreeting: [],
	serverLicense: [],
	serverLicensePrompt: '',
	extensionsGallery: {
		serviceUrl: 'https://open-vsx.org/vscode/gallery',
		itemUrl: 'https://open-vsx.org/vscode/item',
		latestUrlTemplate: 'https://open-vsx.org/vscode/gallery/{publisher}/{name}/latest',
		controlUrl:
			'https://raw.githubusercontent.com/EclipseFdn/publish-extensions/master/extension-control/extensions.json',
	},
	linkProtectionTrustedDomains: [
		'https://open-vsx.org',
		'https://fusionclaw.ai',
		'https://github.com/FusionClawAI',
	],
	// FusionClaw ships its own agent via the injected fusionide-bridge extension. The
	// agent-enabled workbench reads product.defaultChatAgent.extensionId/.chatExtensionId at
	// startup (and crashes to a blank screen if the object is absent), so provide the
	// STRUCTURAL config it needs — SANITIZED: ids point at fusionide-bridge and every GitHub
	// entitlement/token/documentation URL is an empty string, so no Microsoft/GitHub endpoint ships.
	defaultChatAgent: {
		extensionId: BRIDGE_EXTENSION_ID,
		chatExtensionId: BRIDGE_EXTENSION_ID,
		chatExtensionOutputId: BRIDGE_EXTENSION_ID,
		chatExtensionOutputExtensionStateCommand: '',
		documentationUrl: '',
		skusDocumentationUrl: '',
		optimizeUsageDocumentationUrl: '',
		publicCodeMatchesUrl: '',
		managePlanUrl: '',
		upgradePlanUrl: '',
		signUpUrl: '',
		termsStatementUrl: '',
		privacyStatementUrl: '',
		provider: {
			default: { id: 'fusionclaw', name: 'FusionClaw' },
			enterprise: { id: 'fusionclaw', name: 'FusionClaw' },
			google: { id: 'fusionclaw', name: 'FusionClaw' },
			apple: { id: 'fusionclaw', name: 'FusionClaw' },
		},
		providerExtensionId: BRIDGE_EXTENSION_ID,
		providerUriSetting: '',
		providerScopes: [],
		entitlementUrl: '',
		entitlementSignupLimitedUrl: '',
		tokenEntitlementUrl: '',
		mcpRegistryDataUrl: '',
		managedSettingsUrl: '',
		chatQuotaExceededContext: '',
		completionsQuotaExceededContext: '',
		walkthroughCommand: '',
		completionsMenuCommand: '',
		chatRefreshTokenCommand: '',
		generateCommitMessageCommand: '',
		resolveMergeConflictsCommand: '',
		completionsAdvancedSetting: '',
		completionsEnablementSetting: '',
		nextEditSuggestionsSetting: '',
	},
	// Grant proposed chat APIs exclusively to the bundled FusionClaw bridge.
	// Replaces upstream's Microsoft/Copilot proposal map on every rebase.
	extensionEnabledApiProposals: {
		[BRIDGE_EXTENSION_ID]: [...ALLOWED_API_PROPOSALS],
	},
};

function isPlainObject(value) {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function httpsHost(value) {
	if (typeof value !== 'string') {
		return undefined;
	}
	try {
		const parsed = new URL(value);
		return parsed.protocol === 'https:' ? parsed.hostname.toLowerCase() : undefined;
	} catch {
		return undefined;
	}
}

// --- Start FusionIDE ---
// Workbench URL fields select generic browser/Node clients with no mandatory ML-KEM
// policy. FusionClaw service traffic belongs in the bridge and its host transport.
// The two public links in IDENTITY are navigation and a trust entry only.
function checkFusionClawUrl(value, keyPath, found) {
	if (keyPath === 'documentationUrl' && value === IDENTITY.documentationUrl) {
		return;
	}
	if (/^linkProtectionTrustedDomains\[\d+\]$/.test(keyPath) && value === 'https://fusionclaw.ai') {
		return;
	}
	const url = URL.parse(value) ?? URL.parse(value, 'https://example.invalid/');
	const host = url?.hostname.toLowerCase().replace(/\.+$/, '');
	if (host === 'fusionclaw.ai' || host?.endsWith('.fusionclaw.ai')) {
		found.push(`FusionClaw service URL at ${keyPath} requires a transport enforcing TLS 1.3 and ML-KEM`);
	}
}
// --- End FusionIDE ---

function collectForbiddenKeys(node, prefix, found) {
	// --- Start FusionIDE ---
	if (typeof node === 'string') {
		checkFusionClawUrl(node, prefix, found);
		return;
	}
	// --- End FusionIDE ---
	if (Array.isArray(node)) {
		for (let i = 0; i < node.length; i++) {
			collectForbiddenKeys(node[i], `${prefix}[${i}]`, found);
		}
		return;
	}
	if (!isPlainObject(node)) {
		return;
	}
	for (const [key, value] of Object.entries(node)) {
		const keyPath = prefix ? `${prefix}.${key}` : key;
		if (FORBIDDEN_KEYS_LOWER.has(key.toLowerCase())) {
			found.push(`forbidden key present: ${keyPath}`);
		}
		collectForbiddenKeys(value, keyPath, found);
	}
}

function checkDefaultChatAgent(agent, found) {
	if (!isPlainObject(agent)) {
		found.push('defaultChatAgent must be an object');
		return;
	}
	for (const idKey of ['extensionId', 'chatExtensionId', 'chatExtensionOutputId', 'providerExtensionId']) {
		if (agent[idKey] !== BRIDGE_EXTENSION_ID) {
			found.push(`defaultChatAgent.${idKey} is ${agent[idKey]}, expected ${BRIDGE_EXTENSION_ID}`);
		}
	}
	for (const [key, expected] of Object.entries(IDENTITY.defaultChatAgent)) {
		if (expected === '' && agent[key] !== '') {
			found.push(`defaultChatAgent.${key} must be blank, got ${JSON.stringify(agent[key])}`);
		}
	}
	if (!Array.isArray(agent.providerScopes) || agent.providerScopes.length !== 0) {
		found.push('defaultChatAgent.providerScopes must be an empty array');
	}
	if (!isPlainObject(agent.provider)) {
		found.push('defaultChatAgent.provider must be an object');
	} else {
		for (const slot of Object.keys(IDENTITY.defaultChatAgent.provider)) {
			const entry = agent.provider[slot];
			if (!isPlainObject(entry) || entry.id !== 'fusionclaw' || entry.name !== 'FusionClaw') {
				found.push(`defaultChatAgent.provider.${slot} must point at FusionClaw`);
			}
		}
	}
}

function checkApiProposals(proposals, found) {
	if (!isPlainObject(proposals)) {
		found.push('extensionEnabledApiProposals must be an object');
		return;
	}
	for (const [extensionId, granted] of Object.entries(proposals)) {
		const loweredId = extensionId.toLowerCase();
		if (!loweredId.startsWith(FUSIONCLAW_EXTENSION_PREFIX)) {
			found.push(`extensionEnabledApiProposals grants APIs to non-FusionClaw extension: ${extensionId}`);
			continue;
		}
		if (!Array.isArray(granted)) {
			found.push(`extensionEnabledApiProposals.${extensionId} must be an array`);
			continue;
		}
		for (const proposal of granted) {
			if (!ALLOWED_API_PROPOSALS.includes(proposal)) {
				found.push(`extensionEnabledApiProposals.${extensionId} grants unreviewed proposal: ${proposal}`);
			}
			if (BRIDGE_ONLY_PROPOSALS.has(proposal) && loweredId !== BRIDGE_EXTENSION_ID) {
				found.push(`proposal ${proposal} is reserved for ${BRIDGE_EXTENSION_ID}`);
			}
		}
	}
	const bridgeProposals = proposals[BRIDGE_EXTENSION_ID];
	if (!Array.isArray(bridgeProposals)) {
		found.push(`extensionEnabledApiProposals missing required entry for ${BRIDGE_EXTENSION_ID}`);
		return;
	}
	for (const required of ALLOWED_API_PROPOSALS) {
		if (!bridgeProposals.includes(required)) {
			found.push(`extensionEnabledApiProposals.${BRIDGE_EXTENSION_ID} missing required proposal: ${required}`);
		}
	}
}

export function violations(product) {
	const found = [];
	if (!isPlainObject(product)) {
		return ['product.json must contain a JSON object'];
	}
	collectForbiddenKeys(product, '', found);
	for (const [key, value] of Object.entries(IDENTITY.configurationDefaults)) {
		if (product.configurationDefaults?.[key] !== value) {
			found.push(`incorrect configuration default: ${key}`);
		}
	}
	const serializedLower = JSON.stringify(product).toLowerCase();
	for (const needle of FORBIDDEN_SUBSTRINGS) {
		if (serializedLower.includes(needle)) {
			found.push(`forbidden endpoint present: ${needle}`);
		}
	}
	const gallery = product.extensionsGallery;
	if (!isPlainObject(gallery)) {
		found.push('extension gallery is not Open VSX: (unset)');
	} else {
		for (const reqKey of REQUIRED_OPEN_VSX_GALLERY_KEYS) {
			if (httpsHost(gallery[reqKey]) !== OPEN_VSX_HOST) {
				found.push(`extensionsGallery.${reqKey} is not Open VSX: ${gallery[reqKey] || '(unset)'}`);
			}
		}
		for (const [galleryKey, galleryVal] of Object.entries(gallery)) {
			const host = httpsHost(galleryVal);
			if (!host || !ALLOWED_GALLERY_HOSTS.includes(host)) {
				found.push(`extensionsGallery.${galleryKey} points outside Open VSX: ${galleryVal}`);
			}
		}
	}
	for (const emptyArrayKey of ['builtInExtensions', 'builtInExtensionsEnabledWithAutoUpdates', 'serverGreeting', 'serverLicense']) {
		if (!Array.isArray(product[emptyArrayKey]) || product[emptyArrayKey].length !== 0) {
			found.push(`${emptyArrayKey} must be an empty array`);
		}
	}
	if (product.serverLicensePrompt !== '') {
		found.push('serverLicensePrompt must be an empty string');
	}
	for (const identityKey of [
		'nameShort',
		'nameLong',
		'applicationName',
		'dataFolderName',
		'serverApplicationName',
		'serverDataFolderName',
		'urlProtocol',
		'quality',
		'win32AppUserModelId',
		'darwinBundleIdentifier',
		'linuxIconName',
	]) {
		if (product[identityKey] !== IDENTITY[identityKey]) {
			found.push(`${identityKey} is ${product[identityKey]}, expected ${IDENTITY[identityKey]}`);
		}
	}
	checkDefaultChatAgent(product.defaultChatAgent, found);
	checkApiProposals(product.extensionEnabledApiProposals, found);
	return found;
}

function stripForbiddenKeys(node) {
	if (Array.isArray(node)) {
		for (const item of node) {
			stripForbiddenKeys(item);
		}
		return;
	}
	if (!isPlainObject(node)) {
		return;
	}
	for (const key of Object.keys(node)) {
		if (FORBIDDEN_KEYS_LOWER.has(key.toLowerCase())) {
			delete node[key];
		} else {
			stripForbiddenKeys(node[key]);
		}
	}
}

export function applyOverlay(inputProduct) {
	const result = structuredClone(inputProduct);
	stripForbiddenKeys(result);
	Object.assign(result, structuredClone(IDENTITY));
	return result;
}

function main() {
	const product = JSON.parse(readFileSync(PRODUCT, 'utf8'));

	if (process.argv.includes('--check')) {
		const found = violations(product);
		if (found.length > 0) {
			console.error(`product.json violates FusionIDE policy:\n- ${found.join('\n- ')}`);
			process.exit(1);
		}
		console.log('product.json satisfies FusionIDE policy');
		process.exit(0);
	}

	const rewritten = applyOverlay(product);
	const found = violations(rewritten);
	if (found.length > 0) {
		console.error(`overlay did not produce a compliant product.json:\n- ${found.join('\n- ')}`);
		process.exit(1);
	}

	writeFileSync(PRODUCT, `${JSON.stringify(rewritten, null, '\t')}\n`);
	console.log(`product.json rewritten for ${IDENTITY.nameLong}`);
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? '')) {
	main();
}
