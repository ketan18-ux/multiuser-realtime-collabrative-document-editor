import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  PASSWORD_RULES,
  getPasswordStrength,
  validateRegistration,
} from '@collab-editor/shared/validation';
import { Logo } from '../../components/common/Logo.jsx';
import { ThemeToggle } from '../../components/common/ThemeToggle.jsx';
import { Input } from '../../components/common/Input.jsx';
import { Button } from '../../components/common/Button.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';

const STRENGTH_LABELS = ['Weak', 'Fair', 'Good', 'Strong', 'Very strong'];
const STRENGTH_COLORS = [
  'bg-red-500',
  'bg-orange-500',
  'bg-amber-500',
  'bg-blue-500',
  'bg-emerald-500',
];

export function RegisterPage() {
  const { register } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    confirmPassword: '',
  });
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const strength = getPasswordStrength(form.password);

  function updateField(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (fieldErrors[field]) {
      setFieldErrors((prev) => ({ ...prev, [field]: undefined }));
    }
    if (formError) setFormError('');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const errors = validateRegistration(form, { requireConfirmation: true });
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setSubmitting(true);
    setFieldErrors({});
    setFormError('');
    try {
      await register({
        name: form.name,
        email: form.email,
        password: form.password,
      });
      toast.success('Account created! Welcome to CollabDocs.');
      navigate('/dashboard', { replace: true });
    } catch (error) {
      if (error?.fields) {
        setFieldErrors(error.fields);
      }
      setFormError(error?.message || 'Registration failed. Please check your details.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="relative flex min-h-screen flex-col justify-center bg-[#EFEBE4] px-4 py-12 sm:px-6 dark:bg-slate-950">
      <div className="absolute top-4 right-4 sm:top-6 sm:right-6">
        <ThemeToggle />
      </div>
      <div className="mx-auto w-full max-w-md">
        <div className="animate-fade-up mb-8 flex flex-col items-center text-center">
          <Link to="/" className="focus:outline-none">
            <Logo size="lg" />
          </Link>
          <h1 className="mt-5 text-2xl font-bold tracking-tight text-[#2F1F14] dark:text-white">
            Create your account
          </h1>
          <p className="mt-1.5 text-sm text-[#6B503B] dark:text-slate-400">
            Start creating and organizing team documents.
          </p>
        </div>

        <div
          className="animate-pop-in rounded-2xl border border-[#755844] bg-gradient-to-b from-[#94755F] via-[#896A55] to-[#7F604C] p-6 text-[#FFFBF5] shadow-[0_1px_0_rgba(255,248,240,0.24)_inset,0_12px_28px_-8px_rgba(58,39,26,0.38),0_4px_10px_-2px_rgba(58,39,26,0.24)] sm:p-8 dark:border-slate-800 dark:bg-none dark:bg-slate-900 dark:text-slate-100 dark:shadow-xs"
          style={{ animationDelay: '70ms' }}
        >
          {formError && (
            <div
              role="alert"
              className="mb-5 rounded-lg border border-red-400/50 bg-red-950/50 px-4 py-3 text-sm text-red-100 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-300"
            >
              {formError}
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <Input
              label="Full name"
              name="name"
              type="text"
              autoComplete="name"
              placeholder="Enter your full name"
              value={form.name}
              onChange={(e) => updateField('name', e.target.value)}
              error={fieldErrors.name}
              required
            />

            <Input
              label="Team email address"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="Enter your email"
              value={form.email}
              onChange={(e) => updateField('email', e.target.value)}
              error={fieldErrors.email}
              required
            />

            <div className="space-y-2">
              <Input
                label="Password"
                name="password"
                type="password"
                autoComplete="new-password"
                placeholder="Create a strong password"
                value={form.password}
                onChange={(e) => updateField('password', e.target.value)}
                error={fieldErrors.password}
                required
              />

              {form.password.length > 0 && (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center gap-2">
                    <div className="grid flex-1 grid-cols-4 gap-1">
                      {[0, 1, 2, 3].map((step) => (
                        <div
                          key={step}
                          className={`h-1.5 rounded-full transition-colors ${
                            strength > step
                              ? STRENGTH_COLORS[strength]
                              : 'bg-[#5B3D28] dark:bg-slate-700'
                          }`}
                        />
                      ))}
                    </div>
                    <span className="text-xs font-medium text-[#EADAC3] dark:text-slate-400">
                      {STRENGTH_LABELS[strength]}
                    </span>
                  </div>
                  <ul className="grid grid-cols-2 gap-x-2 gap-y-1 text-xs">
                    {PASSWORD_RULES.map((rule) => {
                      const ok = rule.test(form.password);
                      return (
                        <li
                          key={rule.id}
                          className={
                            ok
                              ? 'text-emerald-300 dark:text-emerald-400'
                              : 'text-[#EADAC3] dark:text-slate-400'
                          }
                        >
                          {ok ? '✓' : '○'} {rule.label}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>

            <Input
              label="Confirm password"
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              placeholder="Re-enter your password"
              value={form.confirmPassword}
              onChange={(e) => updateField('confirmPassword', e.target.value)}
              error={fieldErrors.confirmPassword}
              required
            />

            <Button type="submit" className="mt-2 w-full" loading={submitting}>
              Register
            </Button>
          </form>

          <p className="mt-6 text-center text-sm text-[#EADAC3] dark:text-slate-400">
            Already have an account?{' '}
            <Link
              to="/login"
              className="font-semibold text-[#FFE0A6] hover:text-[#FFF7EB] dark:text-blue-400 dark:hover:text-blue-300"
            >
              Sign in
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
