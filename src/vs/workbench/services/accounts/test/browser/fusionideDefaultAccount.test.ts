/*---------------------------------------------------------------------------------------------
 *  Copyright (c) FusionClaw. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// --- Start FusionIDE ---
import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IFileManagedSettingsService, INativeManagedSettingsService } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IRequestService } from '../../../../../platform/request/common/request.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IAuthenticationExtensionsService, IAuthenticationService } from '../../../authentication/common/authentication.js';
import { IWorkbenchEnvironmentService } from '../../../environment/common/environmentService.js';
import { IExtensionService } from '../../../extensions/common/extensions.js';
import { IHostService } from '../../../host/browser/host.js';
import { DefaultAccountProvider } from '../../browser/defaultAccount.js';
import { TestProductService } from '../../../../test/common/workbenchTestServices.js';

suite('FusionIDE DefaultAccountProvider empty product fields', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('signIn handles empty providerScopes with and without additionalScopes', async () => {
		const requestedScopes: (readonly string[])[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		const configuration = new TestConfigurationService();
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		instantiationService.stub(IConfigurationService, configuration);
		instantiationService.stub(IAuthenticationService, {
			declaredProviders: [],
			isAuthenticationProviderRegistered: () => true,
			getAccounts: async () => [],
			getSessions: async () => [],
			createSession: async (_providerId: string, scopes: readonly string[]) => {
				requestedScopes.push(scopes);
				return {
					id: 'session',
					accessToken: 'token',
					account: { id: 'fc-user', label: 'FusionClaw User' },
					scopes,
				};
			},
			onDidChangeDeclaredProviders: Event.None,
			onDidChangeSessions: Event.None,
			onDidRegisterAuthenticationProvider: Event.None,
			onDidUnregisterAuthenticationProvider: Event.None,
		});
		instantiationService.stub(IAuthenticationExtensionsService, {
			getAccountPreference: () => undefined,
			updateAccountPreference: () => undefined,
			onDidChangeAccountPreference: Event.None,
		});
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		instantiationService.stub(IExtensionService, {});
		instantiationService.stub(IRequestService, { onDidCompleteRequest: Event.None });
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IWorkbenchEnvironmentService, { remoteAuthority: undefined, isSessionsWindow: false });
		instantiationService.stub(IProductService, TestProductService);
		instantiationService.stub(IContextKeyService, new MockContextKeyService());
		instantiationService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
		instantiationService.stub(IHostService, { hasFocus: true, onDidChangeFocus: Event.None });
		instantiationService.stub(ICommandService, {});
		instantiationService.stub(INativeManagedSettingsService, {
			_serviceBrand: undefined,
			managedSettings: {},
			onDidChangeManagedSettings: Event.None,
			initialize: async () => ({}),
			updatePolicyDefinitions: async () => ({}),
		});
		instantiationService.stub(IFileManagedSettingsService, {
			_serviceBrand: undefined,
			rawManagedSettings: {},
			managedSettings: {},
			onDidChangeRawManagedSettings: Event.None,
			onDidChangeManagedSettings: Event.None,
			initialize: async () => ({}),
		});

		const provider = disposables.add(instantiationService.createInstance(DefaultAccountProvider, {
			preferredExtensions: ['fusionclaw.fusionide-bridge'],
			authenticationProvider: {
				default: { id: 'fusionclaw', name: 'FusionClaw' },
				enterprise: { id: 'fusionclaw', name: 'FusionClaw' },
				enterpriseProviderConfig: '',
				enterpriseProviderUriSetting: '',
				scopes: [],
			},
			tokenEntitlementUrl: '',
			entitlementUrl: '',
			mcpRegistryDataUrl: '',
			managedSettingsUrl: '',
		}));

		await provider.refresh();
		assert.strictEqual(provider.getDefaultAccountAuthenticationProvider().enterprise, false);
		await provider.signIn();
		await provider.signIn({ additionalScopes: ['profile'] });
		assert.deepStrictEqual(requestedScopes, [[], ['profile']]);
	});
});
// --- End FusionIDE ---
