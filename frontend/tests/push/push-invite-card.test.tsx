import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PushInviteCard, SNOOZE_KEY } from '../../src/features/push/PushInviteCard';
import type { PushSupportState } from '../../src/features/push/pushSupport';

/**
 * 022 (Task 11, D6) : invitation « Recevoir les demandes sur ce téléphone » — visible seulement quand le push de
 * l'appareil peut encore être activé, masquée 7 jours après « Plus tard » (par appareil).
 */

const device = vi.hoisted(() => ({
  state: 'inactive' as PushSupportState | null,
  busy: false,
  error: null as string | null,
  activate: vi.fn(async () => undefined),
  deactivate: vi.fn(async () => undefined),
}));
vi.mock('../../src/features/push/usePushDevice', () => ({ usePushDevice: () => device }));

const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  localStorage.clear();
  device.state = 'inactive';
  device.busy = false;
  device.error = null;
  device.activate.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

const TITLE = 'Recevoir les demandes sur ce téléphone';

describe('PushInviteCard', () => {
  it.each<PushSupportState | null>(['active', 'disabled', 'unsupported', null])('invisible quand l’état est %s', (state) => {
    device.state = state;
    render(<PushInviteCard />);
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('inactive : propose d’activer, et l’activation passe par le hook', async () => {
    render(<PushInviteCard />);
    expect(screen.getByText(TITLE)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Activer les notifications' }));
    expect(device.activate).toHaveBeenCalledOnce();
  });

  it('reactivate : propose de réactiver', async () => {
    device.state = 'reactivate';
    render(<PushInviteCard />);
    await userEvent.click(screen.getByRole('button', { name: 'Réactiver' }));
    expect(device.activate).toHaveBeenCalledOnce();
  });

  it('ios-install : montre les étapes « Sur l’écran d’accueil », sans bouton d’activation', () => {
    device.state = 'ios-install';
    render(<PushInviteCard />);
    const steps = screen.getByRole('list', { name: 'Installer l’application sur l’écran d’accueil' });
    expect(steps.querySelectorAll('li')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Activer les notifications' })).toBeNull();
  });

  it('denied : explique comment réautoriser, sans bouton qui ne pourrait pas marcher', () => {
    device.state = 'denied';
    render(<PushInviteCard />);
    expect(screen.getByText(/Vous avez refusé les notifications pour ce site/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activer les notifications' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Réactiver' })).toBeNull();
  });

  it('affiche l’erreur d’activation', () => {
    device.error = 'Activation impossible.';
    render(<PushInviteCard />);
    expect(screen.getByRole('alert').textContent).toContain('Activation impossible.');
  });

  it('« Plus tard » masque la carte 7 jours, y compris après un rechargement', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-08T10:00:00Z'));
    const { unmount } = render(<PushInviteCard />);
    await userEvent.click(screen.getByRole('button', { name: 'Plus tard' }));
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(Number(localStorage.getItem(SNOOZE_KEY))).toBe(Date.now() + 7 * DAY);
    expect(SNOOZE_KEY).toBe('ljj.pushInvite.snoozedUntil');

    unmount();
    vi.setSystemTime(Date.now() + 7 * DAY - 1000);
    const again = render(<PushInviteCard />);
    expect(screen.queryByText(TITLE)).toBeNull();
    again.unmount();

    vi.setSystemTime(Date.now() + 2000);
    render(<PushInviteCard />);
    expect(screen.getByText(TITLE)).toBeTruthy();
  });

  it('une valeur illisible dans le stockage n’empêche pas l’invitation', () => {
    localStorage.setItem(SNOOZE_KEY, 'pas un nombre');
    render(<PushInviteCard />);
    expect(screen.getByText(TITLE)).toBeTruthy();
  });

  it('les boutons ont une cible tactile d’au moins 44 px', () => {
    render(<PushInviteCard />);
    for (const name of ['Activer les notifications', 'Plus tard']) {
      expect(getComputedStyle(screen.getByRole('button', { name })).minHeight).toBe('44px');
    }
  });
});
