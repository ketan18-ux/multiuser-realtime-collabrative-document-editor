import { describe, it, expect } from 'vitest';
import {
  validateEmail,
  validatePassword,
  validateName,
  validateRegistration,
  validateDocumentTitle,
  getPasswordStrength,
  normalizeEmail,
} from '@collab-editor/shared/validation';
import {
  canEditDocument,
  canDeleteDocument,
  canReadDocument,
} from '@collab-editor/shared/constants';
import { parseCookieHeader } from '../../server/src/utils/cookies.js';

describe('shared validation', () => {
  it('validates email addresses', () => {
    expect(validateEmail('team@company.com')).toBeNull();
    expect(validateEmail('first.last+tag@sub.example.co.uk')).toBeNull();
    for (const bad of ['', 'plain', 'a@b', 'a b@c.com', '@example.com', 'a@.com', 'a@example.c']) {
      expect(validateEmail(bad)).not.toBeNull();
    }
    expect(normalizeEmail('  Team@Company.COM ')).toBe('team@company.com');
  });

  it('enforces the password policy', () => {
    expect(validatePassword('Str0ngPass')).toBeNull();
    expect(validatePassword('short1A')).toMatch(/8 characters/);
    expect(validatePassword('alllowercase1')).toMatch(/uppercase/);
    expect(validatePassword('NoNumbersHere')).toMatch(/number/);
    expect(validatePassword(`A1${'a'.repeat(80)}`)).toMatch(/72 bytes/);
  });

  it('scores password strength from 0 to 4', () => {
    expect(getPasswordStrength('')).toBe(0);
    expect(getPasswordStrength('abc')).toBe(0);
    expect(getPasswordStrength('Str0ngPa')).toBe(3);
    expect(getPasswordStrength('Str0ngPassword!')).toBe(4);
  });

  it('validates names and titles', () => {
    expect(validateName('Jo')).toBeNull();
    expect(validateName(' J ')).toMatch(/at least/);
    expect(validateDocumentTitle('Plan')).toBeNull();
    expect(validateDocumentTitle('  ')).toMatch(/required/);
  });

  it('checks password confirmation when requested', () => {
    const base = { name: 'Valid Name', email: 'a@b.co', password: 'Str0ngPass' };
    expect(
      validateRegistration(
        { ...base, confirmPassword: 'Str0ngPass' },
        { requireConfirmation: true },
      ),
    ).toEqual({});
    expect(
      validateRegistration(
        { ...base, confirmPassword: 'Different1' },
        { requireConfirmation: true },
      ).confirmPassword,
    ).toMatch(/do not match/);
  });

  it('maps permissions to capabilities', () => {
    expect([canReadDocument('view'), canEditDocument('view'), canDeleteDocument('view')]).toEqual([
      true,
      false,
      false,
    ]);
    expect([canEditDocument('edit'), canDeleteDocument('edit')]).toEqual([true, false]);
    expect(canReadDocument('viewer')).toBe(false);
    expect([canEditDocument('owner'), canDeleteDocument('owner')]).toEqual([true, true]);
    expect(canReadDocument(null)).toBe(false);
  });
});

describe('parseCookieHeader', () => {
  it('parses and decodes cookies', () => {
    expect(parseCookieHeader('a=1; ce_session=abc.def; encoded=hello%20world')).toEqual({
      a: '1',
      ce_session: 'abc.def',
      encoded: 'hello world',
    });
    expect(parseCookieHeader(undefined)).toEqual({});
  });
});
