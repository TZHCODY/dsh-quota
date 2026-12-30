/**
 * openai-codex 自动读取 dsh-codex-subscription 凭据库（codex-subscription/accounts）：
 *   1. 没有手动 DSH_USAGE_CODEX_OAUTH_TOKEN 时，读 activeId 对应账号的 access/accountId
 *      并携带 Bearer + ChatGPT-Account-Id 调 /backend-api/wham/usage；
 *   2. 手动 DSH_USAGE_CODEX_OAUTH_TOKEN 存在时优先使用手动令牌；
 *   3. 凭据库缺失/格式非法时回落到 accountNoToken，且永不回传令牌原文；
 *   4. /api/deepseek-usage/accounts 里的 openai-codex.configured 反映自动检测结果。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === '@deepseek-ai/dsh-credentials') {
			return { url: pathToFileURL(join(import.meta.dirname, 'fixtures', 'credentials-stub.mjs')).href, shortCircuit: true };
		}
		if (specifier === '@deepseek-ai/schemastery') {
			return { url: pathToFileURL(join(import.meta.dirname, 'fixtures', 'schemastery-stub.mjs')).href, shortCircuit: true };
		}
		return nextResolve(specifier, context);
	},
});
const { apply } = await import('../lib/index.js');

const USAGE_ROUTE = '/api/deepseek-usage';
const ACCOUNTS_ROUTE = '/api/deepseek-usage/accounts';

function setup({ refs = {}, records = {}, registered = ['openai-codex'] } = {}) {
	const routes = new Map();
	const credentials = {
		async resolve(ref) {
			return Object.prototype.hasOwnProperty.call(refs, ref) ? { value: refs[ref] } : undefined;
		},
		async readRecord(key) {
			return Object.prototype.hasOwnProperty.call(records, key) ? records[key] : undefined;
		},
	};
	const ctx = {
		credentials,
		webServer: {
			host: '127.0.0.1',
			register(route) { routes.set(route.path, route); return () => {}; },
		},
		effect: (fn) => fn(),
		get(name) {
			if (name === 'agentDefaultModel') {
				return { currentSelection: () => ({ provider: 'openai-codex', model: 'gpt-6.2-sol' }) };
			}
			if (name === 'llm') {
				return { listProviders: () => registered.map((id) => ({ id, displayName: id })) };
			}
			return undefined;
		},
		logger: { warn() {}, info() {} },
	};
	apply(ctx, {});
	return routes;
}

async function call(route, path, query = '') {
	const res = {
		statusCode: 0,
		headers: {},
		body: '',
		writeHead(code, headers) { this.statusCode = code; Object.assign(this.headers, headers ?? {}); },
		end(chunk) { this.body = chunk ?? ''; },
	};
	const req = {
		method: 'GET',
		url: path + (query ? `?${query}` : ''),
		headers: { host: '127.0.0.1:55534' },
	};
	await route.handler(req, res);
	assert.equal(res.statusCode, 200, `应 200：${res.body}`);
	return JSON.parse(res.body);
}

function makeWhamResponse(usedPrimary = 18, usedSecondary = 34) {
	return new Response(JSON.stringify({
		plan_type: 'plus',
		rate_limit: {
			primary_window: { used_percent: usedPrimary, limit_window_seconds: 18000, reset_at: 1800000000 },
			secondary_window: { used_percent: usedSecondary, limit_window_seconds: 604800, reset_at: 1800500000 },
		},
	}), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('从 dsh-codex-subscription 凭据库自动读取 active 账号并查询 wham/usage', async () => {
	const calls = [];
	const origFetch = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		calls.push({ url: String(url), headers: init?.headers ?? {} });
		return makeWhamResponse(12, 45);
	};
	try {
		const routes = setup({
			records: {
				'codex-subscription/accounts': {
					kind: 'grant',
					payload: {
						version: 1,
						activeId: 'acc-2',
						accounts: [
							{ id: 'acc-1', credential: { type: 'oauth', access: 'tok-old-1', accountId: 'acct-1' } },
							{ id: 'acc-2', credential: { type: 'oauth', access: 'tok-active-2', accountId: 'acct-2' } },
						],
					},
				},
			},
		});
		const body = await call(routes.get(USAGE_ROUTE), USAGE_ROUTE, 'lang=zh&provider=openai-codex&model=gpt-6.2-sol');
		assert.equal(calls.length, 1);
		assert.equal(calls[0].url, 'https://chatgpt.com/backend-api/wham/usage');
		assert.equal(calls[0].headers.Authorization, 'Bearer tok-active-2');
		assert.equal(calls[0].headers['ChatGPT-Account-Id'], 'acct-2');
		assert.equal(body.errorCode, null);
		assert.equal(body.usage.plan, 'plus');
		assert.deepEqual(body.usage.windows.map((w) => [w.key, w.percent]), [['5h', 12], ['7d', 45]]);
		assert.equal(JSON.stringify(body).includes('tok-active-2'), false);

		const accountsBody = await call(routes.get(ACCOUNTS_ROUTE), ACCOUNTS_ROUTE);
		const codex = accountsBody.oauth.find((item) => item.id === 'openai-codex');
		assert.equal(codex?.configured, true);
	} finally {
		globalThis.fetch = origFetch;
	}
});

test('手动 DSH_USAGE_CODEX_OAUTH_TOKEN 优先于 dsh-codex-subscription 凭据库', async () => {
	const calls = [];
	const origFetch = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		calls.push({ url: String(url), headers: init?.headers ?? {} });
		return makeWhamResponse(5, 10);
	};
	try {
		const routes = setup({
			refs: {
				DSH_USAGE_CODEX_OAUTH_TOKEN: 'tok-manual',
				DSH_USAGE_CODEX_ACCOUNT_ID: 'acct-manual',
			},
			records: {
				'codex-subscription/accounts': {
					kind: 'grant',
					payload: {
						version: 1,
						activeId: 'acc-1',
						accounts: [{ id: 'acc-1', credential: { type: 'oauth', access: 'tok-vault', accountId: 'acct-vault' } }],
					},
				},
			},
		});
		const body = await call(routes.get(USAGE_ROUTE), USAGE_ROUTE, 'lang=zh&provider=openai-codex&model=gpt-6.2-sol');
		assert.equal(body.errorCode, null);
		assert.equal(calls[0].headers.Authorization, 'Bearer tok-manual');
		assert.equal(calls[0].headers['ChatGPT-Account-Id'], 'acct-manual');
	} finally {
		globalThis.fetch = origFetch;
	}
});

test('无手动令牌且凭据库缺失或非法时回落 accountNoToken', async () => {
	const routes = setup({
		records: {
			'codex-subscription/accounts': { kind: 'grant', payload: { version: 1, accounts: [] } },
		},
	});
	const body = await call(routes.get(USAGE_ROUTE), USAGE_ROUTE, 'lang=zh&provider=openai-codex&model=gpt-6.2-sol');
	assert.equal(body.errorCode, 'accountNoToken');
	assert.equal(body.usage, null);

	const accountsBody = await call(routes.get(ACCOUNTS_ROUTE), ACCOUNTS_ROUTE);
	const codex = accountsBody.oauth.find((item) => item.id === 'openai-codex');
	assert.equal(codex?.configured, false);
});
