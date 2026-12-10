import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, Eye, EyeOff } from 'lucide-react';
import { Button, Input } from '@/components/ui';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { AuthLayout } from './AuthLayout';

export function LoginPage() {
  const navigate = useNavigate();
  const { login, loginAsDemoMember } = useAuth();
  const { showToast } = useToast();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const user = await login({ email, password, rememberMe });
      showToast({
        variant: 'success',
        title: `Welcome back, ${user.firstName}`,
      });
      navigate('/account');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to sign in. Check details.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleDemoLogin = () => {
    loginAsDemoMember();
    showToast({
      variant: 'success',
      title: 'Signed in as Adaeze Okafor',
      description: 'Previewing Member Account experience.',
    });
    navigate('/account');
  };

  return (
    <AuthLayout
      title="Sign in"
      subtitle="Enter your credentials to access your KOVA member account."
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
        <Input
          label="Email Address"
          type="email"
          required
          autoComplete="email"
          placeholder="clara@studio.io"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />

        <Input
          label="Password"
          type={showPassword ? 'text' : 'password'}
          required
          autoComplete="current-password"
          placeholder="••••••••"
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

        <div className="flex items-center justify-between text-xs">
          <label className="flex items-center gap-2 text-[#b5b2a8] cursor-pointer">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="h-4 w-4 rounded border-[rgba(243,241,234,0.22)] accent-[#ff3b1d]"
            />
            <span>Keep me signed in</span>
          </label>
          <Link
            to="/forgot-password"
            className="font-medium text-[#f3f1ea] hover:text-[#ff6a3d]"
          >
            Forgot password?
          </Link>
        </div>

        <Button type="submit" size="lg" fullWidth isLoading={loading}>
          Sign In
        </Button>
      </form>

      <div className="relative py-1">
        <div className="absolute inset-0 flex items-center">
          <span className="w-full border-t border-[rgba(243,241,234,0.1)]" />
        </div>
        <div className="relative flex justify-center text-[11px] uppercase tracking-wider">
          <span className="bg-[#17171b] px-3 text-[#807f78]">
            Frontend Preview
          </span>
        </div>
      </div>

      <Button variant="outline" fullWidth onClick={handleDemoLogin}>
        Continue as Demo Member (Adaeze Okafor)
      </Button>

      <p className="text-center text-sm text-[#b5b2a8]">
        New to KOVA?{' '}
        <Link
          to="/register"
          className="font-medium text-[#f3f1ea] underline underline-offset-4 hover:text-[#ff6a3d]"
        >
          Create an account
        </Link>
      </p>
    </AuthLayout>
  );
}
