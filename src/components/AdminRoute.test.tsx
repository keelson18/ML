import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdminRoute from './AdminRoute';

const auth = vi.hoisted(() => ({ profile: null as { role: string } | null, loading: false }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }));

beforeEach(() => { auth.profile = { role: 'admin' }; auth.loading = false; });

describe('AdminRoute', () => {
  // An authenticated admin reaches the protected page at AAL1 without an MFA challenge.
  it('renders administrator content without requesting MFA', () => {
    expect(renderToStaticMarkup(<AdminRoute><p>Admin content</p></AdminRoute>)).toContain('Admin content');
  });

  // The role gate remains in place for non-admin sessions.
  it('continues to deny regular users', () => {
    auth.profile = { role: 'user' };
    expect(renderToStaticMarkup(<AdminRoute><p>Admin content</p></AdminRoute>)).toContain('Admin access required');
  });
});
