import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CheckCircle2 } from 'lucide-react';
import { Button, Input } from '@/components/ui';
import { authService } from '@/services/authService';
import { AuthLayout } from './AuthLayout';

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await authService.requestPasswordReset(email);
      setSent(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to send reset link.'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Reset password"
      subtitle="Enter the email associated with your account and we’ll send recovery instructions."
    >
      {sent ? (
        <div className="space-y-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-6 text-sm text-[#2D6A4F]">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="h-5 w-5 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Reset link prepared</p>
              <p className="mt-1 text-xs leading-relaxed">
                If an account exists for <strong>{email}</strong>, recovery
                instructions have been dispatched. You can also preview the{' '}
                <Link to="/reset-password" className="underline font-medium">
                  Reset Password screen
                </Link>
                .
              </p>
            </div>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-[#B91C1C]"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <Input
            label="Email Address"
            type="email"
            required
            placeholder="you@studio.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />

          <Button type="submit" size="lg" fullWidth isLoading={loading}>
            Send Recovery Link
          </Button>
        </form>
      )}

      <Link
        to="/login"
        className="inline-flex items-center gap-1.5 text-sm font-medium text-[#57554F] hover:text-[#141413]"
      >
        <ArrowLeft className="h-4 w-4" />
        <span>Back to Sign In</span>
      </Link>
    </AuthLayout>
  );
}
