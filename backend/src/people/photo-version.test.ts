import 'reflect-metadata';
import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { SESSION_ACTIVITY } from '../access/decorators';
import { DocumentsController } from './documents.controller';
import { photoVersionOf } from './photo-version';

describe('profile photo version', () => {
  it('is a short tag that changes with every new photo, and null without one', () => {
    const a = photoVersionOf('employees/1/photo/aaa.png');
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(photoVersionOf('employees/1/photo/aaa.png')).toBe(a);
    expect(photoVersionOf('employees/1/photo/bbb.png')).not.toBe(a);
    expect(photoVersionOf(null)).toBeNull();
    expect(photoVersionOf(undefined)).toBeNull();
  });

  it('loading a photo never keeps a session alive (avatars load them on their own)', () => {
    const countsWhen = Reflect.getMetadata(SESSION_ACTIVITY, DocumentsController.prototype.photo) as ((r: Request) => boolean) | undefined;
    expect(countsWhen).toBeTypeOf('function');
    expect(countsWhen!({} as Request)).toBe(false);
  });
});
