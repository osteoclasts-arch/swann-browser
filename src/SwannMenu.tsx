import React, { useRef } from 'react';
import type { Locale } from './i18n';

interface Item {
  ko: string;
  en: string;
  run: () => void;
  hint?: React.ReactNode;
  group?: boolean;
}

export function SwannMenu({
  items,
  native,
  locale,
  active,
}: {
  items: Item[];
  native: boolean;
  locale: Locale;
  active: boolean;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const key = useRef<HTMLButtonElement>(null);
  const dismiss = useRef(false);
  const english = locale === 'en';
  const label = english ? 'Browser menu' : '브라우저 메뉴';
  const open = async (last = false) => {
    const bounds = key.current!.getBoundingClientRect();
    const menu = popup.current!;
    if (native) {
      // A live tab has a WebContentsView above the renderer.
      const index = await window.emergent.shell.browserMenu(
        items.map((i) => ({ label: english ? i.en : i.ko, group: !!i.group })),
        Math.round(bounds.right),
        Math.round(bounds.bottom + 5),
      );
      items[index]?.run();
      return;
    }
    menu.style.top = Math.max(6, Math.min(bounds.bottom + 5, window.innerHeight - 480)) + 'px';
    menu.style.right = Math.max(6, window.innerWidth - bounds.right) + 'px';
    menu.showPopover();
    Array.from(menu.querySelectorAll('button'))
      .at(last ? -1 : 0)
      ?.focus();
  };
  return (
    <>
      <button
        ref={key}
        className={'capsule-icon-btn menuKey' + (active ? ' active' : '')}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-controls="swMenu"
        onPointerDown={() => {
          dismiss.current = !!popup.current?.matches(':popover-open');
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (e.detail && dismiss.current) popup.current?.hidePopover();
          else void open();
          dismiss.current = false;
        }}
        onKeyDown={(e) => {
          if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
            e.preventDefault();
            void open(e.key === 'ArrowUp');
          }
        }}
      >
        <svg width="19" height="19" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.65">
          <path d="M4 8h16M4 16h16" />
        </svg>
      </button>
      <div
        id="swMenu"
        popover="auto"
        role="menu"
        aria-label={label}
        ref={popup}
        onToggle={(e) => key.current?.setAttribute('aria-expanded', String(e.newState === 'open'))}
        onKeyDown={(e) => {
          e.stopPropagation();
          const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
          const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
          if (e.key === 'Escape' || e.key === 'Tab') {
            e.currentTarget.hidePopover();
            key.current?.focus();
            return;
          }
          const target = { Home: 0, End: -1, ArrowUp: i - 1, ArrowDown: (i + 1) % buttons.length }[e.key];
          if (target !== undefined) {
            e.preventDefault();
            buttons.at(target)?.focus();
          }
        }}
      >
        {items.map((item) => (
          <button
            key={item.en}
            role="menuitem"
            tabIndex={-1}
            className={'menuItem' + (item.group ? ' group' : '')}
            onClick={(e) => {
              e.stopPropagation();
              popup.current?.hidePopover();
              item.run();
            }}
          >
            <span>{english ? item.en : item.ko}</span>
            <span lang={english ? 'ko' : 'en'}>{english ? item.ko : item.en}</span>
            <span>{item.hint}</span>
          </button>
        ))}
      </div>
    </>
  );
}
