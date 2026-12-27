/*---------------------------------------------------------------------------------------------
 *  Copyright (c) FusionClaw. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// --- Start FusionIDE ---
import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuItem, ISubmenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import '../../browser/fusionide.menus.contribution.js';

function isCommandItem(item: IMenuItem | ISubmenuItem): item is IMenuItem {
	return 'command' in item;
}

suite('FusionIDE menubar contributions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('gates all bridge-backed File, Help, Tools, and View entries on fusionclaw.bridgeReady', () => {
		const withoutBridge = new MockContextKeyService();
		withoutBridge.createKey('isSessionsWindow', false);
		const withBridge = new MockContextKeyService();
		withBridge.createKey('fusionclaw.bridgeReady', true);
		withBridge.createKey('isSessionsWindow', false);

		const evalWhen = (ctx: MockContextKeyService, item: IMenuItem | ISubmenuItem) =>
			item.when ? item.when.evaluate({ getValue: key => ctx.getContextKeyValue(key) }) : true;

		const expectedIdsByMenu: ReadonlyArray<[MenuId, ReadonlyArray<string>]> = [
			[MenuId.MenubarFileMenu, ['fusionclaw.backToStart', 'fusionclaw.signOut']],
			[MenuId.MenubarHelpMenu, ['fusionclaw.openConfigurations', 'fusionclaw.checkForUpdates']],
			[MenuId.MenubarViewMenu, ['fusionclaw.tools.multi-monitor']],
		];

		for (const [menuId, ids] of expectedIdsByMenu) {
			const items = MenuRegistry.getMenuItems(menuId).filter(isCommandItem);
			for (const id of ids) {
				const item = items.find(entry => entry.command.id === id);
				assert.ok(item, `Expected ${id} in ${menuId.id}`);
				assert.strictEqual(evalWhen(withoutBridge, item), false, `${id} must be hidden when bridgeReady is absent`);
				assert.strictEqual(evalWhen(withBridge, item), true, `${id} must be visible when bridgeReady is true`);
			}
		}

		const toolsMenu = MenuId.for('FusionclawToolsMenu');
		const toolsItems = MenuRegistry.getMenuItems(toolsMenu).filter(isCommandItem);
		assert.ok(toolsItems.length > 0);
		for (const item of toolsItems) {
			assert.strictEqual(evalWhen(withoutBridge, item), false, `${item.command.id} must be hidden when bridgeReady is absent`);
			assert.strictEqual(evalWhen(withBridge, item), true, `${item.command.id} must be visible when bridgeReady is true`);
		}
	});

	test('omits retired loop-engineering command and uses AI Providers label for account-limits', () => {
		const toolsMenu = MenuId.for('FusionclawToolsMenu');
		const toolsItems = MenuRegistry.getMenuItems(toolsMenu).filter(isCommandItem);
		assert.strictEqual(toolsItems.some(item => item.command.id === 'fusionclaw.tools.loop-engineering'), false);
		const aiProviders = toolsItems.find(item => item.command.id === 'fusionclaw.tools.account-limits');
		assert.ok(aiProviders);
		const title = typeof aiProviders.command.title === 'string' ? aiProviders.command.title : aiProviders.command.title.value;
		assert.strictEqual(title, 'AI Providers');
	});

	test('keeps Multi-Monitor Support out of the agent-sessions window', () => {
		const item = MenuRegistry.getMenuItems(MenuId.MenubarViewMenu)
			.filter(isCommandItem)
			.find(entry => entry.command.id === 'fusionclaw.tools.multi-monitor');
		assert.ok(item?.when);
		const sessionsWindow = new MockContextKeyService();
		sessionsWindow.createKey('fusionclaw.bridgeReady', true);
		sessionsWindow.createKey('isSessionsWindow', true);
		assert.strictEqual(item.when.evaluate({ getValue: key => sessionsWindow.getContextKeyValue(key) }), false);
	});
});
// --- End FusionIDE ---
