import { Link } from 'react-router-dom';
import { Eyebrow, RevealBlock, SplitLines } from '@/components/editorial';
import { KovaLockup } from '@/components/brand/Logo';

export function Footer() {
  return (
    <footer
      id="contact"
      className="border-t border-[rgba(243,241,234,0.1)] bg-[#08080a] pt-[var(--section)] px-[var(--gutter)] text-[#f3f1ea]"
    >
      {/* Editorial Contact Callout */}
      <div className="pb-16 lg:pb-24">
        <Eyebrow>Studio Concierge</Eyebrow>

        <h2 className="mt-6 max-w-[18ch] font-display text-5xl sm:text-7xl lg:text-[7.5rem] uppercase leading-[0.92] tracking-[-0.01em] text-[#f3f1ea]">
          <SplitLines lines={['Built for the long haul.', 'Ask us anything.']} />
        </h2>

        <RevealBlock delayMs={120}>
          <p className="mt-8 max-w-[46ch] text-lg sm:text-[1.375rem] leading-[1.45] text-[#807f78]">
            Bespoke studio orders, material inquiries, or 5-year hardware service —
            our industrial design team reads every note.
          </p>
        </RevealBlock>

        <RevealBlock delayMs={200}>
          <a
            href="mailto:concierge@kova.studio"
            className="group mt-10 inline-flex items-baseline gap-3 sm:gap-4 font-sans text-2xl sm:text-5xl font-semibold tracking-[-0.01em] text-[#f3f1ea] break-all transition-all duration-[340ms] ease-out hover:translate-x-[14px] hover:text-[#ff3b1d]"
          >
            <span>concierge@kova.studio</span>
            <span className="text-[#ff3b1d]" aria-hidden="true">
              ↗
            </span>
          </a>
        </RevealBlock>
      </div>

      {/* Footer Navigation Grid */}
      <div className="border-t border-[rgba(243,241,234,0.1)] py-14">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
          {/* Signature */}
          <div className="lg:col-span-5">
            <p className="text-[#f3f1ea]">
              <span className="sr-only">KOVA</span>
              <KovaLockup className="text-[40px] sm:text-[52px]" />
            </p>
            <p className="mt-4 text-[13px] font-medium uppercase tracking-[0.22em] text-[#807f78]">
              Precision objects for daily motion.
            </p>
            <p className="mt-4 max-w-sm text-sm leading-relaxed text-[#807f78]">
              Engineered in Copenhagen & San Francisco. Bredgade 45 · 548 Market St.
            </p>
          </div>

          {/* Collections */}
          <div className="lg:col-span-2">
            <h3 className="text-[13px] font-medium uppercase tracking-[0.22em] text-[#807f78]">
              Collections
            </h3>
            <ul className="mt-4 space-y-2.5 text-base">
              {[
                { label: 'All Objects', to: '/shop' },
                { label: 'Modular Carry', to: '/shop/modular-carry' },
                { label: 'Technical Apparel', to: '/shop/technical-apparel' },
                { label: 'Desk Instruments', to: '/shop/desk-instruments' },
                { label: 'Travel Systems', to: '/shop/travel-systems' },
              ].map((link) => (
                <li key={link.to}>
                  <Link
                    to={link.to}
                    className="group inline-flex items-center text-[#807f78] hover:text-[#f3f1ea] transition-colors duration-300"
                  >
                    <span className="h-px w-0 bg-[#ff3b1d] transition-all duration-300 group-hover:mr-2.5 group-hover:w-5" />
                    <span>{link.label}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Client Care */}
          <div className="lg:col-span-2">
            <h3 className="text-[13px] font-medium uppercase tracking-[0.22em] text-[#807f78]">
              Client Care
            </h3>
            <ul className="mt-4 space-y-2.5 text-base">
              {[
                { label: 'Member Account', to: '/account' },
                { label: 'Track an Order', to: '/account/orders' },
                { label: 'Shopping Bag', to: '/cart' },
                { label: 'Saved Wishlist', to: '/account/wishlist' },
              ].map((link) => (
                <li key={link.to}>
                  <Link
                    to={link.to}
                    className="group inline-flex items-center text-[#807f78] hover:text-[#f3f1ea] transition-colors duration-300"
                  >
                    <span className="h-px w-0 bg-[#ff3b1d] transition-all duration-300 group-hover:mr-2.5 group-hover:w-5" />
                    <span>{link.label}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Copyright */}
          <div className="lg:col-span-3 lg:text-right flex flex-col justify-between gap-4">
            <p className="font-mono text-xs uppercase tracking-[0.18em] text-[#807f78]">
              5-Year Hardware Guarantee · USD ($)
            </p>
            <p className="text-[13px] uppercase tracking-[0.18em] text-[#807f78]">
              © {new Date().getFullYear()} KOVA Studio Objects. All rights reserved.
            </p>
          </div>
        </div>
      </div>
    </footer>
  );
}
