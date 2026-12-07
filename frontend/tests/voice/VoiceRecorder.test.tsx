import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceRecorder, type VoiceRecording } from '../../src/features/voice/VoiceRecorder';
import { FakeMediaRecorder, installFakeMedia } from '../mocks/media-recorder';

/** T034 — enregistreur vocal : enregistrer, réécouter, refaire, limites, refus du micro. */

function Harness({ maxSeconds = 180, onChange }: { maxSeconds?: number; onChange?: (r: VoiceRecording | null) => void }) {
  const [value, setValue] = useState<VoiceRecording | null>(null);
  return (
    <>
      <VoiceRecorder
        maxSeconds={maxSeconds}
        value={value}
        onChange={(recording) => {
          setValue(recording);
          onChange?.(recording);
        }}
      />
      <p data-testid="value">{value ? `${value.mimeType} ${value.durationSeconds}s` : 'aucun'}</p>
    </>
  );
}

describe('VoiceRecorder', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

  async function record(u: ReturnType<typeof user>, seconds: number): Promise<void> {
    await u.click(screen.getByRole('button', { name: 'Enregistrer un message vocal' }));
    await act(async () => {
      vi.advanceTimersByTime(seconds * 1000);
    });
    await u.click(await screen.findByRole('button', { name: 'Arrêter l’enregistrement' }));
  }

  it('enregistre, propose la réécoute, et renvoie le vocal au formulaire', async () => {
    installFakeMedia({ supportedTypes: ['audio/mp4'] });
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const u = user();

    await record(u, 5);

    expect(screen.getByTestId('value')).toHaveTextContent('audio/mp4 5s');
    expect(screen.getByRole('button', { name: 'Lire le message vocal' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Refaire l’enregistrement' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(/Enregistrement terminé/);
    expect(FakeMediaRecorder.instances[0].mimeType).toBe('audio/mp4');
  });

  it('« Refaire » remplace l’ancien enregistrement', async () => {
    installFakeMedia();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const u = user();

    await record(u, 3);
    await u.click(screen.getByRole('button', { name: 'Refaire l’enregistrement' }));
    expect(screen.getByTestId('value')).toHaveTextContent('aucun');
    await record(u, 7);

    expect(screen.getByTestId('value')).toHaveTextContent('7s');
    expect(FakeMediaRecorder.instances).toHaveLength(2);
  });

  it('« Supprimer » retire le vocal', async () => {
    installFakeMedia();
    render(<Harness />);
    const u = user();
    await record(u, 3);
    await u.click(screen.getByRole('button', { name: 'Supprimer le message vocal' }));
    expect(screen.getByTestId('value')).toHaveTextContent('aucun');
    expect(screen.getByRole('button', { name: 'Enregistrer un message vocal' })).toBeVisible();
  });

  it('avertit à 80 % de la durée maximale et arrête automatiquement à 100 %', async () => {
    installFakeMedia();
    render(<Harness maxSeconds={10} />);
    const u = user();

    await u.click(screen.getByRole('button', { name: 'Enregistrer un message vocal' }));
    await act(async () => {
      vi.advanceTimersByTime(8_000);
    });
    expect(screen.getByText(/Plus que 2 secondes/)).toBeVisible();

    await act(async () => {
      vi.advanceTimersByTime(2_500);
    });
    expect(FakeMediaRecorder.instances[0].state).toBe('inactive');
    expect(screen.getByTestId('value')).toHaveTextContent('10s');
    expect(screen.getByRole('status')).toHaveTextContent(/Durée maximale atteinte/);
  });

  it('refuse un enregistrement de moins d’une seconde', async () => {
    installFakeMedia();
    render(<Harness />);
    const u = user();

    await u.click(screen.getByRole('button', { name: 'Enregistrer un message vocal' }));
    await u.click(await screen.findByRole('button', { name: 'Arrêter l’enregistrement' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Le message est trop court');
    expect(screen.getByTestId('value')).toHaveTextContent('aucun');
  });

  it('explique comment autoriser le micro quand l’accès est refusé', async () => {
    installFakeMedia({ permission: 'denied' });
    render(<Harness />);
    await user().click(screen.getByRole('button', { name: 'Enregistrer un message vocal' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/micro/);
    expect(alert).toHaveTextContent(/description écrite/);
  });

  // Audit du 2026-12-04 (M4) : l'utilisateur quitte la page pendant la demande d'autorisation du micro, puis accepte.
  it('n’enregistre rien et libère le micro si la page est quittée pendant la demande d’autorisation', async () => {
    installFakeMedia();
    const track = { stop: vi.fn() };
    let grant!: () => void;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(
          () =>
            new Promise<MediaStream>((resolve) => {
              grant = () => resolve({ getTracks: () => [track] } as unknown as MediaStream);
            }),
        ),
      },
    });
    const onChange = vi.fn();
    const view = render(<Harness maxSeconds={10} onChange={onChange} />);

    await user().click(screen.getByRole('button', { name: 'Enregistrer un message vocal' }));
    view.unmount();
    await act(async () => {
      grant();
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(12_000);
    });

    expect(track.stop).toHaveBeenCalled();
    expect(FakeMediaRecorder.instances).toHaveLength(0);
    expect(onChange).not.toHaveBeenCalled();
  });

  /** Micro accordé tout de suite, avec une piste observable (pour vérifier qu'elle est libérée). */
  function micWithTrack(): { stop: ReturnType<typeof vi.fn> } {
    const track = { stop: vi.fn() };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] }) as unknown as MediaStream) },
    });
    return track;
  }

  // Audit du 2026-12-04 (m9) : l'enregistreur ne peut pas démarrer après l'autorisation du micro.
  it('signale l’échec et libère le micro si l’enregistreur ne peut pas démarrer', async () => {
    installFakeMedia();
    const track = micWithTrack();
    class Throwing extends FakeMediaRecorder {
      constructor(stream: MediaStream, options?: { mimeType?: string }) {
        super(stream, options);
        throw new DOMException('Format refusé', 'NotSupportedError');
      }
    }
    vi.stubGlobal('MediaRecorder', Throwing);
    render(<Harness />);

    await user().click(screen.getByRole('button', { name: 'Enregistrer un message vocal' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/Impossible d’accéder au micro/);
    expect(screen.getByRole('button', { name: 'Enregistrer un message vocal' })).toBeEnabled();
    expect(track.stop).toHaveBeenCalled();
  });

  // Audit du 2026-12-04 (m9) : le navigateur arrête l'enregistrement de lui-même (micro débranché, autorisation
  // retirée) : on sort de l'enregistrement, on garde ce qui a été enregistré et on libère le micro.
  it('garde le vocal et libère le micro si le navigateur arrête l’enregistrement', async () => {
    installFakeMedia();
    const track = micWithTrack();
    render(<Harness />);
    const u = user();

    await u.click(screen.getByRole('button', { name: 'Enregistrer un message vocal' }));
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    await act(async () => {
      FakeMediaRecorder.instances[0].stop(); // arrêt par le navigateur : événements dataavailable puis stop
    });

    expect(screen.queryByRole('button', { name: 'Arrêter l’enregistrement' })).not.toBeInTheDocument();
    expect(screen.getByTestId('value')).toHaveTextContent('3s');
    expect(screen.getByRole('status')).toHaveTextContent(/Enregistrement interrompu/);
    expect(track.stop).toHaveBeenCalled();
  });

  it('sort de l’enregistrement si l’enregistreur s’arrête sans rien remonter', async () => {
    installFakeMedia();
    const track = micWithTrack();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user().click(screen.getByRole('button', { name: 'Enregistrer un message vocal' }));
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    FakeMediaRecorder.instances[0].state = 'inactive'; // arrêté sans événement ni donnée
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    // Délai de grâce : les événements d'un arrêt arrivent un peu après le changement d'état.
    expect(screen.getByRole('button', { name: 'Arrêter l’enregistrement' })).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });

    expect(screen.queryByRole('button', { name: 'Arrêter l’enregistrement' })).not.toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(/Impossible d’accéder au micro/);
    expect(onChange).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
  });

  it('garde le vocal quand les événements de l’arrêt arrivent après le changement d’état (navigateur réel)', async () => {
    installFakeMedia();
    class Delayed extends FakeMediaRecorder {
      override stop(): void {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        setTimeout(() => {
          this.ondataavailable?.({ data: new Blob(['audio'], { type: this.mimeType }) });
          this.onstop?.();
        }, 400);
      }
    }
    vi.stubGlobal('MediaRecorder', Delayed);
    render(<Harness />);
    const u = user();

    await record(u, 4);
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });

    expect(screen.getByTestId('value')).toHaveTextContent('4s');
    expect(screen.getByRole('status')).toHaveTextContent(/Enregistrement terminé/);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('signale un navigateur qui ne permet pas d’enregistrer', () => {
    installFakeMedia({ available: false });
    render(<Harness />);
    expect(screen.getByRole('alert')).toHaveTextContent(/ne permet pas d’enregistrer/);
    expect(screen.queryByRole('button', { name: 'Enregistrer un message vocal' })).not.toBeInTheDocument();
  });
});
