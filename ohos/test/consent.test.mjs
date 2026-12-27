import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compile } from './ets.mjs';

const consent = {};
compile('pages/Consent')(consent, () => ({}));
const { compareStatement, Match } = consent;

for (const locale of ['zh', 'en']) {
  const source = new URL(`../../arb/intl_${locale}.arb`, import.meta.url);
  const statement = JSON.parse(readFileSync(source, 'utf8')).disclaimerNoServiceStatement;

  test(`${locale}: IME preview must not enable confirmation, even for the complete text`, () => {
    assert.equal(compareStatement(statement, statement, true), Match.Partial);
    assert.equal(compareStatement(statement, statement, false), Match.Complete);
    assert.equal(compareStatement(`${statement}!`, statement, true), Match.Partial);
    assert.equal(compareStatement(`${statement}!`, statement, false), Match.Mismatch);
  });

  test(`${locale}: only a completed restatement with optional outer whitespace matches`, () => {
    assert.equal(compareStatement('', statement, false), Match.Partial);
    assert.equal(compareStatement(`  ${statement.slice(0, -1)}`, statement, false), Match.Partial);
    assert.equal(compareStatement(`\n${statement}  `, statement, false), Match.Complete);
    assert.equal(compareStatement(statement.slice(1), statement, false), Match.Mismatch);
    assert.equal(compareStatement(statement, '', false), Match.Partial);
  });
}
