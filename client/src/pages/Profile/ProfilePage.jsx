import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { validateName } from '@collab-editor/shared/validation';
import { AppShell } from '../../components/layout/AppShell.jsx';
import { Input } from '../../components/common/Input.jsx';
import { Button } from '../../components/common/Button.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { formatFullDateTime, getInitials } from '../../utils/formatters.js';

export function ProfilePage() {
  const { user, updateProfile, logout } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const [name, setName] = useState(user?.name || '');
  const [nameError, setNameError] = useState('');
  const [saving, setSaving] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    setName(user?.name || '');
  }, [user?.name]);

  async function handleSave(event) {
    event.preventDefault();
    const validationError = validateName(name);
    if (validationError) {
      setNameError(validationError);
      return;
    }

    setSaving(true);
    setNameError('');
    try {
      await updateProfile({ name });
      toast.success('Profile updated.');
    } catch (err) {
      setNameError(err?.fields?.name || err?.message || 'Could not update profile.');
    } finally {
      setSaving(false);
    }
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await logout();
      toast.info('Signed out.');
      navigate('/login', { replace: true });
    } catch {
      toast.error('Failed to sign out.');
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <AppShell>
      <div className="mx-auto max-w-2xl space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Profile
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            View your account details and update your display name.
          </p>
        </div>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-4 border-b border-slate-100 pb-6 dark:border-slate-800">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-blue-600 text-lg font-semibold text-white">
              {getInitials(user?.name)}
            </div>
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">{user?.name}</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">{user?.email}</p>
            </div>
          </div>

          <form onSubmit={handleSave} className="mt-6 space-y-4">
            <Input
              label="Display name"
              name="name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (nameError) setNameError('');
              }}
              error={nameError}
              required
            />

            <Input
              label="Email address"
              name="email"
              type="email"
              value={user?.email || ''}
              disabled
              hint="Email addresses cannot be changed in Phase 1."
            />

            <div className="flex justify-end pt-2">
              <Button type="submit" loading={saving}>
                Save changes
              </Button>
            </div>
          </form>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Account information
          </h2>
          <dl className="mt-4 divide-y divide-slate-100 text-sm dark:divide-slate-800">
            <div className="flex justify-between py-2.5">
              <dt className="text-slate-500 dark:text-slate-400">Account ID</dt>
              <dd className="font-mono text-xs text-slate-700 dark:text-slate-300">{user?.id}</dd>
            </div>
            <div className="flex justify-between py-2.5">
              <dt className="text-slate-500 dark:text-slate-400">Member since</dt>
              <dd className="text-slate-700 dark:text-slate-300">
                {formatFullDateTime(user?.createdAt)}
              </dd>
            </div>
            <div className="flex justify-between py-2.5">
              <dt className="text-slate-500 dark:text-slate-400">Last updated</dt>
              <dd className="text-slate-700 dark:text-slate-300">
                {formatFullDateTime(user?.updatedAt)}
              </dd>
            </div>
          </dl>

          <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-5 dark:border-slate-800">
            <div>
              <p className="text-sm font-medium text-slate-900 dark:text-white">Session</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Sign out of your account on this browser.
              </p>
            </div>
            <Button variant="danger" size="sm" onClick={handleLogout} loading={loggingOut}>
              Logout
            </Button>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
