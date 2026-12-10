import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, Eye, EyeOff } from 'lucide-react';
import { Button, Input } from '@/components/ui';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { cn } from '@/utils/cn';
import { AuthLayout } from './AuthLayout';

export function RegisterPage() {
  const navigate = useNavigate();
  const { register } = useAuth();
  const { showToast } = useToast();

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const strength = useMemo(() => {
    let score = 0;
    if (password.length >= 8) score++;
    if (/[A-Z]/.test(password)) score++;
    if (/[0-9]/.test(password)) score++;
    if (/[^A-Za-z0-9]/.test(password)) score++;
    return score;
  }, [password]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    setLoading(true);
    try {
      await register({ firstName, lastName, email, password, acceptTerms });
      showToast({
        variant: 'success',
        title: 'Account created',
        description: 'Welcome to KOVA Studio.',
      });
      navigate('/account');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to create account.'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Create account"
      subtitle="Register for serialized warranty tracking, saved addresses, and rapid checkout."
    >
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-[#ff6b5b]"
        >
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            label="First Name"
            required
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
          />
          <Input
            label="Last Name"
            required
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
          />
        </div>

        <Input
          label="Email Address"
          type="email"
          required
          autoComplete="email"
          placeholder="you@studio.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />

        <div className="space-y-2">
          <Input
            label="Password"
            type={showPassword ? 'text' : 'password'}
            required
            autoComplete="new-password"
            placeholder="Minimum 8 characters"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            rightAdornment={
              <button
                type="button"
                onClick={() => setShowPassword((p) => !p)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="p-1 text-[#807f78] hover:text-[#f3f1ea] cursor-pointer"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            }
          />
          {password && (
            <div className="space-y-1">
              <div className="grid grid-cols-4 gap-1.5">
                {[1, 2, 3, 4].map((level) => (
                  <span
                    key={level}
                    className={cn(
                      'h-1 rounded-full transition-colors',
                      strength >= level
                        ? strength >= 3
                          ? 'bg-[#6fcf97]'
                          : 'bg-[#ff3b1d]'
                        : 'bg-[#1d1d22]'
                    )}
                  />
                ))}
              </div>
              <p className="text-[11px] text-[#807f78]">
                Strength:{' '}
                {strength <= 1
                  ? 'Weak'
                  : strength === 2
                    ? 'Fair'
                    : strength === 3
                      ? 'Good'
                      : 'Strong'}
              </p>
            </div>
          )}
        </div>

        <label className="flex items-start gap-2.5 text-xs text-[#b5b2a8] cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={acceptTerms}
            onChange={(e) => setAcceptTerms(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-[rgba(243,241,234,0.22)] accent-[#ff3b1d]"
          />
          <span>
            I agree to the KOVA Terms of Sale and Privacy Policy.
          </span>
        </label>

        <Button type="submit" size="lg" fullWidth isLoading={loading}>
          Create Account
        </Button>
      </form>

      <p className="text-center text-sm text-[#b5b2a8]">
        Already a member?{' '}
        <Link
          to="/login"
          className="font-medium text-[#f3f1ea] underline underline-offset-4 hover:text-[#ff6a3d]"
        >
          Sign in
        </Link>
      </p>
    </AuthLayout>
  );
}
