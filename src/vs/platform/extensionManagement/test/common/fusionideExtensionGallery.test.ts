/*---------------------------------------------------------------------------------------------
 *  Copyright (c) FusionClaw. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// --- Start FusionIDE ---
import assert from 'assert';
import { VSBuffer, bufferToStream } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IRequestContext, IRequestOptions } from '../../../../base/parts/request/common/request.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../environment/common/environment.js';
import { FileService } from '../../../files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../log/common/log.js';
import product from '../../../product/common/product.js';
import { IProductService } from '../../../product/common/productService.js';
import { AuthInfo, Credentials, IRequestService } from '../../../request/common/request.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { AllowedExtensionsService } from '../../common/allowedExtensionsService.js';
import { ExtensionGalleryManifestStatus, ExtensionGalleryResourceType, IExtensionGalleryManifest, IExtensionGalleryManifestService } from '../../common/extensionGalleryManifest.js';
import { ExtensionGalleryServiceWithNoStorageService } from '../../common/extensionGalleryService.js';

class EnvironmentServiceMock extends mock<IEnvironmentService>() {
	override readonly serviceMachineIdResource: URI;
	constructor(serviceMachineIdResource: URI) {
		super();
		this.serviceMachineIdResource = serviceMachineIdResource;
		this.isBuilt = true;
	}
}

class EmptyControlRequestService implements IRequestService {
	readonly _serviceBrand: undefined;
	readonly onDidCompleteRequest = Event.None;

	async request(_options: IRequestOptions, _token: CancellationToken): Promise<IRequestContext> {
		return {
			res: { statusCode: 200, headers: {} },
			stream: bufferToStream(VSBuffer.fromString(JSON.stringify({ malicious: [] }))),
		};
	}

	async resolveProxy(_url: string): Promise<string | undefined> { return undefined; }
	async lookupAuthorization(_authInfo: AuthInfo): Promise<Credentials | undefined> { return undefined; }
	async lookupKerberosAuthorization(_url: string): Promise<string | undefined> { return undefined; }
	async loadCertificates(): Promise<string[]> { return []; }
}

function createManifestService(): IExtensionGalleryManifestService {
	const manifest: IExtensionGalleryManifest = {
		version: '1.0.0',
		resources: [
			{ id: 'https://open-vsx.test/vscode/gallery', type: ExtensionGalleryResourceType.ExtensionQueryService },
		],
		capabilities: { extensionQuery: {} },
	};
	return {
		_serviceBrand: undefined,
		extensionGalleryManifestStatus: ExtensionGalleryManifestStatus.Available,
		onDidChangeExtensionGalleryManifestStatus: Event.None,
		onDidChangeExtensionGalleryManifest: Event.None,
		getExtensionGalleryManifest: async () => manifest,
	};
}

suite('FusionIDE extension gallery control manifest', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(productService: IProductService): ExtensionGalleryServiceWithNoStorageService {
		const serviceMachineIdResource = joinPath(URI.file('tests').with({ scheme: 'vscode-tests' }), 'machineid');
		const environmentService = new EnvironmentServiceMock(serviceMachineIdResource);
		const fileService = disposables.add(new FileService(new NullLogService()));
		const provider = disposables.add(new InMemoryFileSystemProvider());
		disposables.add(fileService.registerProvider(serviceMachineIdResource.scheme, provider));
		const configurationService = new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const allowedExtensionsService = disposables.add(new AllowedExtensionsService(productService, configurationService));
		return new ExtensionGalleryServiceWithNoStorageService(
			new EmptyControlRequestService(),
			new NullLogService(),
			environmentService,
			NullTelemetryService,
			fileService,
			productService,
			configurationService,
			allowedExtensionsService,
			createManifestService(),
		);
	}

	const testGallery = {
		serviceUrl: 'https://open-vsx.test/vscode/gallery',
		controlUrl: 'https://open-vsx.test/control.json',
		extensionUrlTemplate: 'https://open-vsx.test/vscode/unpkg/{publisher}/{name}/{version}/{path}',
		resourceUrlTemplate: 'https://open-vsx.test/vscode/asset/{publisher}/{name}/{version}/Microsoft.VisualStudio.Code.WebResources/{path}',
		nlsBaseUrl: 'https://open-vsx.test/nls',
	};

	test('does not mark fusionclaw.fusionide-bridge as deprecated when extensionId matches chatExtensionId', async () => {
		const productService: IProductService = {
			_serviceBrand: undefined,
			...product,
			extensionsGallery: testGallery,
			defaultChatAgent: {
				...product.defaultChatAgent,
				extensionId: 'fusionclaw.fusionide-bridge',
				chatExtensionId: 'fusionclaw.fusionide-bridge',
			},
		};
		const manifest = await createService(productService).getExtensionsControlManifest();
		assert.strictEqual(manifest.deprecated['fusionclaw.fusionide-bridge'], undefined);
	});

	test('still marks a separate completions extension as deprecated in favor of chatExtensionId', async () => {
		const productService: IProductService = {
			_serviceBrand: undefined,
			...product,
			extensionsGallery: testGallery,
			defaultChatAgent: {
				...product.defaultChatAgent,
				extensionId: 'example.completions',
				chatExtensionId: 'example.chat',
			},
		};
		const manifest = await createService(productService).getExtensionsControlManifest();
		assert.strictEqual(manifest.deprecated['example.completions']?.disallowInstall, true);
		assert.strictEqual(manifest.deprecated['example.completions']?.extension?.id, 'example.chat');
	});
});
// --- End FusionIDE ---
