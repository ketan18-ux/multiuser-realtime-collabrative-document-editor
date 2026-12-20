import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { validateLogin } from '@collab-editor/shared/validation';
import { Logo } from '../../components/common/Logo.jsx';
import { ThemeToggle } from '../../components/common/ThemeToggle.jsx';
import { Input } from '../../components/common/Input.jsx';
import { Button } from '../../components/common/Button.jsx';
import { PasswordToggleButton } from '../../components/common/PasswordToggleButton.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';

export function LoginPage() {
  const { login } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const cardRef = useRef(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [passwordAnimPhase, setPasswordAnimPhase] = useState('idle');
  const [remember, setRemember] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const redirectTo = location.state?.from?.pathname || '/dashboard';

  function handleCardMouseMove(event) {
    const card = cardRef.current;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${event.clientX - rect.left}px`);
    card.style.setProperty('--my', `${event.clientY - rect.top}px`);
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const errors = validateLogin({ email, password });
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setSubmitting(true);
    setFieldErrors({});
    setFormError('');
    try {
      await login({ email, password, remember });
      toast.success('Signed in successfully.');
      navigate(redirectTo, { replace: true });
    } catch (error) {
      if (error?.fields) setFieldErrors(error.fields);
      setFormError(error?.message || 'Invalid email or password.');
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
            Sign in to your workspace
          </h1>
          <p className="mt-1.5 text-sm text-[#6B503B] dark:text-slate-400">
            Access your documents and continue editing.
          </p>
        </div>

        <div className="animate-pop-in" style={{ animationDelay: '70ms' }}>
          <div
            ref={cardRef}
            onMouseMove={handleCardMouseMove}
            className="login-card-popup overflow-hidden rounded-2xl border border-[#755844] bg-gradient-to-b from-[#94755F] via-[#896A55] to-[#7F604C] p-6 text-[#FFFBF5] shadow-[0_1px_0_rgba(255,248,240,0.24)_inset,0_12px_28px_-8px_rgba(58,39,26,0.38),0_4px_10px_-2px_rgba(58,39,26,0.24)] hover:border-[#B69476] hover:shadow-[0_1px_0_rgba(255,248,240,0.34)_inset,0_24px_50px_-12px_rgba(58,39,26,0.48),0_10px_22px_-6px_rgba(58,39,26,0.28)] sm:p-8 dark:border-slate-800 dark:bg-none dark:bg-slate-900 dark:text-slate-100 dark:shadow-xs dark:hover:border-blue-500/50 dark:hover:shadow-[0_24px_56px_-12px_rgba(0,0,0,0.72),0_0_32px_-8px_rgba(59,130,246,0.34)]"
          >
            <div
              aria-hidden="true"
              className="login-card-spotlight pointer-events-none absolute inset-0 rounded-2xl"
            />
            <div className="relative z-10">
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
                  label="Email address"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="Enter your email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: undefined }));
                    if (formError) setFormError('');
                  }}
                  error={fieldErrors.email}
                  required
                />

                <Input
                  label="Password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (fieldErrors.password)
                      setFieldErrors((p) => ({ ...p, password: undefined }));
                    if (formError) setFormError('');
                  }}
                  error={fieldErrors.password}
                  required
                  className={passwordAnimPhase === 'opening' ? 'animate-password-reveal' : ''}
                  rightElement={
                    <PasswordToggleButton
                      visible={showPassword}
                      onToggle={() => setShowPassword((v) => !v)}
                      onAnimationChange={setPasswordAnimPhase}
                    />
                  }
                />

                <label className="flex items-center gap-2 text-sm text-[#EADAC3] dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                    className="h-4 w-4 rounded border-[#C9B18B] accent-[#D9A760] focus:ring-[#D9A760] dark:border-slate-300 dark:accent-blue-600 dark:focus:ring-blue-500"
                  />
                  Remember this session for 30 days
                </label>

                <Button type="submit" className="mt-2 w-full" loading={submitting}>
                  Login
                </Button>
              </form>

              <p className="mt-6 text-center text-sm text-[#EADAC3] dark:text-slate-400">
                Don’t have an account?{' '}
                <Link
                  to="/register"
                  className="font-semibold text-[#FFE0A6] hover:text-[#FFF7EB] dark:text-blue-400 dark:hover:text-blue-300"
                >
                  Create an account
                </Link>
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
