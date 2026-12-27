/*---------------------------------------------------------------------------------------------
 *  Copyright (c) FusionClaw. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// --- Start FusionIDE ---
import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { fusionideAllowsMicrophone, fusionideBuildWebviewAllowAttribute } from '../../browser/webviewElement.js';

suite('FusionIDE webview media permissions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('allows microphone only for allowlisted FusionClaw extensions case-insensitively', () => {
		assert.strictEqual(fusionideAllowsMicrophone('fusionclaw.fusionide-bridge'), true);
		assert.strictEqual(fusionideAllowsMicrophone('FusionClaw.FusionIDE-Bridge'), true);
		assert.strictEqual(fusionideAllowsMicrophone('thirdparty.voice'), false);
		assert.strictEqual(fusionideAllowsMicrophone(''), false);
		assert.strictEqual(fusionideAllowsMicrophone(undefined), false);
	});

	test('builds outer iframe allow attribute with microphone only when allowlisted', () => {
		assert.strictEqual(
			fusionideBuildWebviewAllowAttribute('fusionclaw.fusionide-bridge', false),
			'cross-origin-isolated; autoplay; local-network-access; clipboard-read; clipboard-write; microphone'
		);
		assert.strictEqual(
			fusionideBuildWebviewAllowAttribute('thirdparty.ext', false),
			'cross-origin-isolated; autoplay; local-network-access; clipboard-read; clipboard-write'
		);
		assert.strictEqual(
			fusionideBuildWebviewAllowAttribute('fusionclaw.fusionide-bridge', true),
			'cross-origin-isolated; autoplay; local-network-access; microphone'
		);
		assert.strictEqual(
			fusionideBuildWebviewAllowAttribute(undefined, true),
			'cross-origin-isolated; autoplay; local-network-access'
		);
	});
});
// --- End FusionIDE ---
