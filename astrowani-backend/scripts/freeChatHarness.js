// Exercise production generate() without starting the admin, database, or analytics clients.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = path.resolve(__dirname, '../src/freeChatAi.js');
const source = fs.readFileSync(file, 'utf8');
const loadEngine = (post, overrides = {}, getKundliContext = async () => '', dependencies = {}) => {
  const app = { exports: {} };
  const modules = {
    axios: { post },
    jsonwebtoken: {},
    '@supabase/supabase-js': { createClient: () => ({}) },
    './customerLookup': {},
    './adminRoutes': {},
    './audience': {},
    './freeChatConsultation': require('../src/freeChatConsultation'),
    './freeChatMoves': require('../src/freeChatMoves'),
    './freeChatSessions': require('../src/freeChatSessions'),
    './freeChatUsage': require('../src/freeChatUsage'),
    './freeChatStream': require('../src/freeChatStream'),
    './freeChatMemory': require('../src/freeChatMemory'),
    './freeChatKundli': { getKundliContext },
    './freeChatDirector': require('../src/freeChatDirector'),
    ...dependencies,
  };
  vm.runInNewContext(source, {
    module: app, require: (name) => {
      assert.ok(name in modules, 'unexpected dependency: ' + name);
      return modules[name];
    },
    process: { env: { GEMINI_API_KEY: 'mock-1', GEMINI_API_KEY_CONSULT: 'mock-2', ...overrides } },
    console, AbortSignal, Date, Set, Map, Math, URL, setTimeout, clearTimeout,
  }, { filename: file });
  return { ...app.exports._test, register:app.exports };
};
const fixture = (...args) => loadEngine(...args).generate;
fixture.loadEngine = loadEngine;
fixture.v3 = (post, overrides, chart) => fixture(post, { ...overrides, FREE_CHAT_ENGINE:'v3' }, chart);
module.exports = fixture;
