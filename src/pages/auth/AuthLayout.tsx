import React from 'react';
import { Link } from 'react-router-dom';
import { KovaLockup } from '@/components/brand/Logo';

export interface AuthLayoutProps {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}

export function AuthLayout({ title, subtitle, children }: AuthLayoutProps) {
  return (
    <div className="mx-auto grid min-h-[calc(100vh-140px)] max-w-[1440px] grid-cols-1 lg:grid-cols-12">
      {/* Editorial Visual Panel */}
      <div className="relative hidden lg:flex lg:col-span-6 flex-col justify-between overflow-hidden border-r border-[rgba(243,241,234,0.1)] bg-[#111114] p-12 text-[#f3f1ea]">
        <img
          src="/images/desk-lamp.jpg"
          alt="KOVA Studio Workspace"
          className="absolute inset-0 h-full w-full object-cover opacity-40 grayscale"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#08080a] via-[#08080a]/60 to-transparent" />
        <div className="relative z-10">
          <Link
            to="/"
            aria-label="KOVA Home"
            className="inline-flex text-[22px] text-[#f3f1ea] transition-colors duration-300 hover:text-[#ff3b1d]"
          >
            <KovaLockup />
          </Link>
        </div>

        <div className="relative z-10 max-w-md space-y-4">
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#ff3b1d]">
            Member Access
          </p>
          <h2 className="font-display uppercase tracking-[-0.01em] text-4xl leading-[0.95]">
            Manage serialized objects, warranty records, and express dispatch.
          </h2>
          <p className="text-sm text-[#807f78] leading-relaxed">
            Access order tracking, saved studio addresses, and early invitations
            to small-batch hardware runs.
          </p>
        </div>
      </div>

      {/* Form Panel */}
      <div className="flex items-center justify-center px-4 py-12 sm:px-8 lg:col-span-6">
        <div className="w-full max-w-md space-y-7">
          <div>
            <h1 className="font-display uppercase leading-[0.95] text-4xl sm:text-5xl tracking-[-0.01em] text-[#f3f1ea]">
              {title}
            </h1>
            <p className="mt-2 text-sm text-[#b5b2a8]">{subtitle}</p>
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}
