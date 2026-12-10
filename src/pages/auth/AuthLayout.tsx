import React from 'react';
import { Link } from 'react-router-dom';

export interface AuthLayoutProps {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}

export function AuthLayout({ title, subtitle, children }: AuthLayoutProps) {
  return (
    <div className="mx-auto grid min-h-[calc(100vh-140px)] max-w-[1440px] grid-cols-1 lg:grid-cols-12">
      {/* Editorial Visual Panel */}
      <div className="relative hidden lg:flex lg:col-span-6 flex-col justify-between overflow-hidden bg-[#141413] p-12 text-[#FAF9F6]">
        <img
          src="/images/desk-lamp.jpg"
          alt="KOVA Studio Workspace"
          className="absolute inset-0 h-full w-full object-cover opacity-35"
        />
        <div className="relative z-10">
          <Link
            to="/"
            className="inline-flex items-center gap-2 font-display text-lg font-bold tracking-[0.14em]"
          >
            <span className="h-2.5 w-2.5 rounded-[3px] bg-[#C45A32]" />
            <span>KOVA</span>
          </Link>
        </div>

        <div className="relative z-10 max-w-md space-y-4">
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#C45A32]">
            Member Access
          </p>
          <h2 className="font-display text-3xl font-semibold leading-tight">
            Manage serialized objects, warranty records, and express dispatch.
          </h2>
          <p className="text-sm text-[#B7B3A9] leading-relaxed">
            Access order tracking, saved studio addresses, and early invitations
            to small-batch hardware runs.
          </p>
        </div>
      </div>

      {/* Form Panel */}
      <div className="flex items-center justify-center px-4 py-12 sm:px-8 lg:col-span-6">
        <div className="w-full max-w-md space-y-7">
          <div>
            <h1 className="font-display text-3xl font-semibold tracking-tight text-[#141413]">
              {title}
            </h1>
            <p className="mt-2 text-sm text-[#57554F]">{subtitle}</p>
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}
