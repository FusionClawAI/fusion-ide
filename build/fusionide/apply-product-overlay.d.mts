/*---------------------------------------------------------------------------------------------
 *  Copyright (c) FusionClaw. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Type declarations for the plain-JS FusionIDE product overlay script so TypeScript tests
// under build/fusionide/ typecheck cleanly under build/tsconfig.json.

export declare const FORBIDDEN_KEYS: readonly string[];
export declare const FORBIDDEN_SUBSTRINGS: readonly string[];
export declare const ALLOWED_GALLERY_HOSTS: readonly string[];
export declare const BRIDGE_EXTENSION_ID: string;
export declare const ALLOWED_API_PROPOSALS: readonly string[];
export declare const IDENTITY: Readonly<Record<string, unknown>>;

export declare function violations(product: unknown): string[];
export declare function applyOverlay(inputProduct: Record<string, unknown>): Record<string, unknown>;
