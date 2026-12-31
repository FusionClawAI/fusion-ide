/*---------------------------------------------------------------------------------------------
 *  Copyright (c) FusionClaw. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { suite, test } from 'node:test';
import {
	ALLOWED_API_PROPOSALS,
	BRIDGE_EXTENSION_ID,
	IDENTITY,
	applyOverlay,
	violations,
} from './apply-product-overlay.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const productJsonPath = path.join(repoRoot, 'product.json');

function readCommittedProduct(): Record<string, unknown> {
	return JSON.parse(fs.readFileSync(productJsonPath, 'utf8')) as Record<string, unknown>;
}

suite('FusionIDE apply-product-overlay', () => {
	test('committed product.json satisfies policy via violations() and CLI --check', () => {
		const product = readCommittedProduct();
		assert.deepStrictEqual(violations(product), []);

		const stdout = execFileSync(process.execPath, [
			path.join(repoRoot, 'build', 'fusionide', 'apply-product-overlay.mjs'),
			'--check',
		], { cwd: repoRoot, encoding: 'utf8' });
		assert.match(stdout, /satisfies FusionIDE policy/);
	});

	test('applyOverlay cleans upstream Microsoft/Copilot keys and sets bridge API proposals', () => {
		const upstreamProduct: Record<string, unknown> = {
			nameShort: 'Code - OSS',
			nameLong: 'Code - OSS',
			applicationName: 'code-oss',
			win32x64AppId: '{{KEEP-ME}}',
			enableTelemetry: true,
			aiConfig: { ariaKey: 'secret' },
			webBuiltInExtensions: [{ name: 'ms-vscode.test' }],
			builtInExtensions: [{ name: 'ms-vscode.js-debug' }],
			builtInExtensionsEnabledWithAutoUpdates: ['ms-vscode.js-debug'],
			extensionsGallery: {
				serviceUrl: 'https://marketplace.visualstudio.com/_apis/public/gallery',
				nlsBaseUrl: 'https://www.vscode-unpkg.net/_lp/',
				cacheUrl: 'https://vscode.blob.core.windows.net/gallery/index',
			},
			configurationSync: {
				updateUrl: 'https://update.code.visualstudio.com',
				nested: { EnableTelemetry: true },
			},
			extensionEnabledApiProposals: {
				'github.copilot-chat': ['defaultChatParticipant'],
				'ms-vscode.remote-explorer': ['resolvers'],
			},
		};

		const rewritten = applyOverlay(upstreamProduct);
		assert.deepStrictEqual(violations(rewritten), []);
		assert.strictEqual(rewritten.win32x64AppId, '{{KEEP-ME}}');
		assert.deepStrictEqual(rewritten.extensionEnabledApiProposals, {
			[BRIDGE_EXTENSION_ID]: [...ALLOWED_API_PROPOSALS],
		});
		assert.deepStrictEqual(rewritten.configurationSync, { nested: {} });
		assert.deepStrictEqual(rewritten.builtInExtensions, []);
		assert.deepStrictEqual(rewritten.builtInExtensionsEnabledWithAutoUpdates, []);
	});

	test('applyOverlay is idempotent on committed product.json', () => {
		const committed = readCommittedProduct();
		const rewritten = applyOverlay(committed);
		assert.deepStrictEqual(rewritten, committed);
	});

	test('rejects nested forbidden keys and mixed-case forbidden endpoints', () => {
		const base = readCommittedProduct();

		const withNestedKey = structuredClone(base);
		withNestedKey.configurationSync = { nlsBaseUrl: 'https://example.invalid' };
		assert.ok(violations(withNestedKey).some(v => v.includes('configurationSync.nlsBaseUrl')));

		const withMixedCaseHost = structuredClone(base);
		withMixedCaseHost.documentationUrl = 'https://Marketplace.VisualStudio.com/docs';
		assert.ok(violations(withMixedCaseHost).some(v => v.includes('marketplace.visualstudio.com')));

		const withCdnHost = structuredClone(base);
		withCdnHost.documentationUrl = 'https://MAIN.VSCODE-CDN.NET/assets';
		assert.ok(violations(withCdnHost).some(v => v.includes('vscode-cdn.net')));
	});

	// --- Start FusionIDE ---
	test('keeps first-party service endpoints out of generic workbench clients', () => {
		const base = readCommittedProduct();
		assert.strictEqual(base.documentationUrl, 'https://fusionclaw.ai/docs');
		assert.ok((base.linkProtectionTrustedDomains as string[]).includes('https://fusionclaw.ai'));
		for (const endpoint of [
			'https://API.FusionClaw.ai./v1',
			'wss://relay-ws.fusionclaw.ai',
			'//cloud.fusionclaw.ai/service',
			'http://fusionclaw.ai',
			'https://fusionclaw.ai/docs',
		]) {
			const product = applyOverlay({ ...base, additionalServices: [{ endpoint }] });
			assert.ok(violations(product).some(issue => issue.includes('additionalServices[0].endpoint') && issue.includes('ML-KEM')));
		}
		assert.ok(violations({ ...base, documentationUrl: 'https://fusionclaw.ai/api' }).length);
		assert.ok(violations({ ...base, linkProtectionTrustedDomains: ['https://api.fusionclaw.ai'] }).length);
		assert.deepStrictEqual(violations({ ...base, other: 'https://example.invalid/fusionclaw.ai' }), []);
	});
	// --- End FusionIDE ---

	test('rejects non-Open-VSX gallery URLs, insecure schemes, and extra gallery hosts', () => {
		const base = readCommittedProduct();

		const badItem = structuredClone(base);
		(badItem.extensionsGallery as Record<string, unknown>).itemUrl = 'https://example.invalid/item';
		assert.ok(violations(badItem).some(v => v.includes('extensionsGallery.itemUrl')));

		const httpGallery = structuredClone(base);
		(httpGallery.extensionsGallery as Record<string, unknown>).publisherUrl = 'http://open-vsx.org/publishers';
		assert.ok(violations(httpGallery).some(v => v.includes('extensionsGallery.publisherUrl')));

		const extraHost = structuredClone(base);
		(extraHost.extensionsGallery as Record<string, unknown>).searchUrl = 'https://evil.example/search';
		assert.ok(violations(extraHost).some(v => v.includes('extensionsGallery.searchUrl')));
	});

	test('rejects non-empty builtInExtensions, tampered defaultChatAgent, and unsafe API proposals', () => {
		const base = readCommittedProduct();

		const withBuiltin = structuredClone(base);
		withBuiltin.builtInExtensions = [{ name: 'foo.bar' }];
		assert.ok(violations(withBuiltin).some(v => v.includes('builtInExtensions')));

		const tamperedChat = structuredClone(base);
		(tamperedChat.defaultChatAgent as Record<string, unknown>).entitlementUrl = 'https://api.github.com/copilot_internal/user';
		assert.ok(violations(tamperedChat).some(v => v.includes('defaultChatAgent.entitlementUrl')));

		const foreignProposal = structuredClone(base);
		(foreignProposal.extensionEnabledApiProposals as Record<string, unknown>)['other.ext'] = ['defaultChatParticipant'];
		assert.ok(violations(foreignProposal).some(v => v.includes('non-FusionClaw extension')));

		const reservedProposal = structuredClone(base);
		(reservedProposal.extensionEnabledApiProposals as Record<string, unknown>)['fusionclaw.fusionide-shell'] = ['chatProvider'];
		assert.ok(violations(reservedProposal).some(v => v.includes('reserved for')));

		const missingBridgeProposal = structuredClone(base);
		(missingBridgeProposal.extensionEnabledApiProposals as Record<string, unknown>)[BRIDGE_EXTENSION_ID] = ['defaultChatParticipant'];
		assert.ok(violations(missingBridgeProposal).some(v => v.includes('missing required proposal')));

		assert.strictEqual(IDENTITY.nameShort, 'FusionIDE');
	});
});
