import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { GET } from '../src/app/route';

function page(name: string, login?: { is_admin: boolean }) {
  const storage = new Map<string, string>();
  if (login) storage.set('wow_login_data', JSON.stringify({
    keycard_code: login.is_admin ? 'TESTADMIN1' : 'TESTUSER01',
    login_time: new Date().toISOString(),
    ...login,
  }));
  const nodes = new Map<string, any>();
  const document = {
    addEventListener: vi.fn(),
    getElementById: (id: string) => {
      if (!nodes.has(id)) nodes.set(id, { style: {}, textContent: '', disabled: false, value: '', valueAsNumber: 1 });
      return nodes.get(id);
    },
    querySelector: () => ({ style: {}, disabled: false, innerHTML: '' }),
    createElement: () => ({ innerHTML: '', style: {} }),
  };
  const fetch = vi.fn(async () => new Response(JSON.stringify({
    success: true,
    data: { message: '登录验证成功', data: { keycard_code: 'TESTADMIN1', status: 'admin', is_admin: true, permissions: 'all' } },
  }), { status: 200 }));
  const context = vm.createContext({
    document, fetch, Headers, console,
    window: { location: { href: '' } },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  vm.runInContext(readFileSync('public/config.js', 'utf8'), context);
  const html = readFileSync(`public/${name}.html`, 'utf8');
  for (const script of html.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)) {
    vm.runInContext(script[1], context);
  }
  return { context, document, storage, fetch };
}

describe('migrated management pages', () => {
  it.each([
    ['http://0.0.0.0:3000/', 'http://45.149.186.232:3000/'],
    ['http://127.0.0.1:3000/', 'https://cards.example.test/'],
    ['https://cards.example.test/', 'https://cards.example.test/'],
  ])('keeps the browser origin when the server sees %s', (internalUrl, browserUrl) => {
    const response = GET(new Request(internalUrl));
    expect(response.status).toBe(307);
    expect(response.headers.get('Location')).toBe('/index.html');
    expect(new URL(response.headers.get('Location')!, browserUrl).href)
      .toBe(new URL('/index.html', browserUrl).href);
  });

  it('uses the existing nested login response and the same-origin API', async () => {
    const { context, document, storage, fetch } = page('login');
    document.getElementById('keycardInput').value = 'TESTADMIN1';
    await vm.runInContext('handleLogin({ preventDefault() {} })', context);
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/v1/admin/login');
    expect(JSON.parse(storage.get('wow_login_data')!)).toMatchObject({ is_admin: true, keycard_code: 'TESTADMIN1' });
    expect(context.window.location.href).toBe('manage.html');
  });

  it('redirects regular users away from generation and settings pages', () => {
    const generate = page('generate', { is_admin: false });
    expect(vm.runInContext('checkLoginStatus()', generate.context)).toBe(false);
    expect(generate.context.window.location.href).toBe('manage.html');
    const settings = page('settings', { is_admin: false });
    expect(vm.runInContext('checkAdminAccess()', settings.context)).toBe(false);
    expect(settings.context.window.location.href).toBe('manage.html');
  });

  it('escapes notes and devices when rendering cards', () => {
    const { context } = page('manage', { is_admin: true });
    const html = vm.runInContext(`createKeycardRow({
      code: 'TESTUSER01', status: 'active', permissions: [], total_logins: 1,
      current_device: '<svg/onload=alert(1)>', device_list: ['<img src=x onerror=alert(1)>'],
      notes: '<img src=x onerror=alert(1)>', created_by: 'TESTADMIN1'
    }).innerHTML`, context);
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<svg/onload');
    expect(html).toContain('&lt;img');
  });

  it('selects all filtered cards across virtual rows and preserves selections outside the filter', () => {
    const { context, document } = page('manage', { is_admin: true });
    const visibleCheckbox = { checked: false };
    Object.assign(document, { querySelectorAll: () => [visibleCheckbox] });
    const selectAll = document.getElementById('selectAllCheckbox');
    selectAll.checked = true;

    vm.runInContext(`
      isAdminUser = true;
      currentDisplayData = [{ code: 'CARD000001' }, { code: 'CARD000002' }];
      selectedKeycards.add('OTHER00001');
      toggleSelectAll();
    `, context);
    expect(visibleCheckbox.checked).toBe(true);
    expect(vm.runInContext(`createKeycardRow({
      code: 'CARD000002', status: 'active', permissions: [], device_list: []
    }).innerHTML`, context)).toContain('value="CARD000002" checked');

    vm.runInContext(`toggleKeycardSelection({ value: 'CARD000002', checked: false });`, context);
    expect(selectAll.indeterminate).toBe(true);
    vm.runInContext('toggleSelectAll()', context);
    expect(visibleCheckbox.checked).toBe(false);
    expect(vm.runInContext('[...selectedKeycards]', context)).toEqual(['OTHER00001']);
  });
});
