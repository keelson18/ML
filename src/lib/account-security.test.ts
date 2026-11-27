import { beforeEach, describe, expect, it, vi } from 'vitest';
import { changePasswordWithReauthentication, isValidAvatarBytes, validateAvatarFile } from './account-security';

const mocks = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  updateUser: vi.fn(),
}));

vi.mock('./supabase', () => ({
  supabase: { auth: {
    signInWithPassword: mocks.signInWithPassword,
    updateUser: mocks.updateUser,
  } },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.signInWithPassword.mockResolvedValue({ error: null });
  mocks.updateUser.mockResolvedValue({ error: null });
});

describe('account security helpers', () => {
  it('verifies the current password before changing it', async () => {
    await changePasswordWithReauthentication('owner@example.test', 'CurrentPassword1', 'NewPassword123');
    expect(mocks.signInWithPassword).toHaveBeenCalledWith({ email: 'owner@example.test', password: 'CurrentPassword1' });
    expect(mocks.updateUser).toHaveBeenCalledWith({ password: 'NewPassword123' });
    expect(mocks.signInWithPassword.mock.invocationCallOrder[0]).toBeLessThan(mocks.updateUser.mock.invocationCallOrder[0]);
  });

  it('rejects a wrong current password without calling updateUser', async () => {
    mocks.signInWithPassword.mockResolvedValue({ error: new Error('auth detail') });
    await expect(changePasswordWithReauthentication('owner@example.test', 'wrong', 'NewPassword123')).rejects.toThrow('Password could not be updated. Check your current password and try again.');
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it('validates avatar magic bytes and the 2 MB limit', async () => {
    expect(isValidAvatarBytes('image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(isValidAvatarBytes('image/png', new Uint8Array([0x00, 0x00, 0x00, 0x00]))).toBe(false);
    await expect(validateAvatarFile(new File([new Uint8Array([0xff, 0xd8, 0xff])], 'avatar.jpg', { type: 'image/jpeg' }))).resolves.toBeUndefined();
    await expect(validateAvatarFile(new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' }))).rejects.toThrow('Choose an image no larger than 2 MB.');
  });
});
