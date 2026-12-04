import { describe, expect, it } from 'vitest';
import { redactUrlCredentials } from './url.js';

describe('redactUrlCredentials', () => {
  it('redacts password while keeping username, host, port, and path', () => {
    expect(
      redactUrlCredentials('redis://default:s3cr3tPass@172.31.252.26:6379/2')
    ).toBe('redis://default:***@172.31.252.26:6379/2');
  });

  it('redacts empty-username password URLs', () => {
    expect(
      redactUrlCredentials('redis://:s3cr3tPass@172.31.252.26:6379/2')
    ).toBe('redis://:***@172.31.252.26:6379/2');
  });

  it('redacts standalone userinfo tokens when no password separator exists', () => {
    expect(
      redactUrlCredentials('redis://secretTokenOnly@172.31.252.26:6379/2')
    ).toBe('redis://***@172.31.252.26:6379/2');
  });

  it('leaves credential-free URLs unchanged', () => {
    expect(redactUrlCredentials('redis://localhost:6379/0')).toBe(
      'redis://localhost:6379/0'
    );
  });

  it('redacts sensitive query parameters while preserving non-sensitive ones', () => {
    expect(
      redactUrlCredentials(
        'rediss://user:p%40ss@redis.example.com:6380/0?password=abc&token=xyz&tls=true'
      )
    ).toBe(
      'rediss://user:***@redis.example.com:6380/0?password=REDACTED&token=REDACTED&tls=true'
    );
  });

  it('handles unencoded @ in passwords and malformed URLs safely without exposing secrets', () => {
    expect(
      redactUrlCredentials(
        'redis://default:p@ss@word@172.31.252.26:6379/2?password=abc'
      )
    ).toBe('redis://default:***@172.31.252.26:6379/2?password=REDACTED');
    expect(
      redactUrlCredentials('redis://default:secret@invalid host:6379')
    ).toBe('redis://***@invalid host:6379');
    expect(
      redactUrlCredentials(
        'redis://default:p@ss@word@invalid host:6379/2?password=abc'
      )
    ).toBe('redis://***@invalid host:6379/2?[REDACTED]');
    expect(redactUrlCredentials('redis://bad host/path@token')).toBe(
      '[REDACTED]'
    );
    expect(redactUrlCredentials('not-a-valid-url-with-secret')).toBe(
      '[REDACTED]'
    );
  });
});
