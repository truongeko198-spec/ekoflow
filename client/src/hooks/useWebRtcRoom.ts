import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalTrackPublication, Room } from 'livekit-client';
import { api } from '../api';
import i18n from '../i18n';

export interface MediaDeviceOption {
  deviceId: string;
  label: string;
  kind: MediaDeviceKind;
}

export interface RemotePeerStream {
  peerId: string;
  userId: string;
  name: string;
  stream: MediaStream;
  muted?: boolean;
  camOn?: boolean;
  screenOn?: boolean;
}

interface UseWebRtcRoomOptions {
  open: boolean;
  huddleId: string | null;
  onNotice: (msg: string) => void;
  onRoomClosed?: (reason: string) => void;
}

function classifyHardwareError(err: any, kind: 'camera' | 'mic' | 'screen'): string {
  const name = err?.name || '';
  if (kind === 'screen') {
    if (name === 'NotAllowedError') return i18n.t('calls:rtc.screenDenied');
    return i18n.t('calls:rtc.screenFailed');
  }
  const device = i18n.t(kind === 'camera' ? 'calls:rtc.camera' : 'calls:rtc.mic');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return i18n.t('calls:rtc.permission', { device });
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return i18n.t('calls:rtc.busy', { device });
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return i18n.t('calls:rtc.notFound', { device });
  }
  if (name === 'AbortError' || name === 'SecurityError') {
    return i18n.t('calls:rtc.blocked', { device });
  }
  return i18n.t('calls:rtc.connectFailed', { device, message: err?.message || i18n.t('calls:rtc.hardwareError') });
}

function isPolicyBlocked(feature: 'camera' | 'microphone' | 'display-capture'): boolean {
  try {
    const pp = (document as any).permissionsPolicy || (document as any).featurePolicy;
    if (pp?.allowsFeature && pp.allowsFeature(feature) === false) return true;
  } catch {}
  return false;
}

function emitWs(type: string, payload: Record<string, any>) {
  window.dispatchEvent(new CustomEvent('ekoflow:ws-send', { detail: { type, payload } }));
}

export function useWebRtcRoom({ open, huddleId, onNotice, onRoomClosed }: UseWebRtcRoomOptions) {
  const [cameras, setCameras] = useState<MediaDeviceOption[]>([]);
  const [microphones, setMicrophones] = useState<MediaDeviceOption[]>([]);
  const [speakers, setSpeakers] = useState<MediaDeviceOption[]>([]);
  const [selectedCamId, setSelectedCamId] = useState('');
  const [selectedMicId, setSelectedMicId] = useState('');
  const [selectedSpeakerId, setSelectedSpeakerId] = useState('');

  const [muted, setMuted] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [hasRealCam, setHasRealCam] = useState(false);
  const [hasRealMic, setHasRealMic] = useState(false);
  const [hasRealScreen, setHasRealScreen] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [lastError, setLastError] = useState<string | null>(null);
  const [permissionState, setPermissionState] = useState<{ camera: string; microphone: string; screen: string }>({
    camera: 'prompt',
    microphone: 'prompt',
    screen: 'prompt',
  });

  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<RemotePeerStream[]>([]);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);

  const audioStreamRef = useRef<MediaStream | null>(null);
  const videoStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef<
    Map<
      string,
      {
        pc: RTCPeerConnection;
        userId: string;
        name: string;
        stream: MediaStream;
        isOfferer?: boolean;
        reportedRelaySent?: number;
        reportedRelayRecv?: number;
      }
    >
  >(new Map());
  const iceServersRef = useRef<RTCIceServer[]>([{ urls: 'stun:stun.l.google.com:19302' }]);
  // SFU mode (LiveKit): one connection to the server instead of one per participant.
  const sfuRoomRef = useRef<Room | null>(null);
  const sfuModuleRef = useRef<typeof import('livekit-client') | null>(null);
  const sfuPubsRef = useRef<Map<'audio' | 'video', LocalTrackPublication>>(new Map());
  const sfuPeersRef = useRef<Map<string, { userId: string; name: string; stream: MediaStream; muted: boolean; camOn: boolean; screenOn: boolean }>>(new Map());
  const sfuQueueRef = useRef<Promise<void>>(Promise.resolve());
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRafRef = useRef<number | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const recordStartRef = useRef<number>(0);
  const onNoticeRef = useRef(onNotice);
  // Latest acquire functions, so a track that ends (device unplugged) can switch to another device.
  const acquireAudioRef = useRef<((deviceId?: string) => Promise<boolean>) | null>(null);
  const acquireVideoRef = useRef<((deviceId?: string) => Promise<boolean>) | null>(null);
  const onRoomClosedRef = useRef(onRoomClosed);
  onNoticeRef.current = onNotice;
  onRoomClosedRef.current = onRoomClosed;

  const clearError = useCallback(() => setLastError(null), []);

  const refreshPermissionSnapshot = useCallback(async () => {
    const next = { camera: 'prompt', microphone: 'prompt', screen: 'granted' };
    try {
      if (window.ekoflowDesktop?.getPermissions) {
        const snap = await window.ekoflowDesktop.getPermissions();
        next.camera = snap.appPermissions.camera;
        next.microphone = snap.appPermissions.microphone;
        next.screen = snap.appPermissions.screen;
      } else if (navigator.permissions?.query) {
        try {
          const c = await navigator.permissions.query({ name: 'camera' as PermissionName });
          next.camera = c.state;
        } catch {}
        try {
          const m = await navigator.permissions.query({ name: 'microphone' as PermissionName });
          next.microphone = m.state;
        } catch {}
      }
    } catch {}
    setPermissionState(next);
    return next;
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const cams = list
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({ deviceId: d.deviceId, label: d.label || i18n.t('calls:rtc.cameraN', { n: idx + 1 }), kind: d.kind }));
      const mics = list
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({ deviceId: d.deviceId, label: d.label || i18n.t('calls:rtc.micN', { n: idx + 1 }), kind: d.kind }));
      const spks = list
        .filter((d) => d.kind === 'audiooutput')
        .map((d, idx) => ({ deviceId: d.deviceId, label: d.label || i18n.t('calls:rtc.speakerN', { n: idx + 1 }), kind: d.kind }));
      setCameras(cams);
      setMicrophones(mics);
      setSpeakers(spks);
      // Pick the first device when none is chosen, or when the chosen one was unplugged.
      const gone = (id: string, list: { deviceId: string }[]) => Boolean(id) && !list.some((d) => d.deviceId === id);
      if (cams[0] && (!selectedCamId || gone(selectedCamId, cams))) setSelectedCamId(cams[0].deviceId);
      if (mics[0] && (!selectedMicId || gone(selectedMicId, mics))) setSelectedMicId(mics[0].deviceId);
      if (spks[0] && (!selectedSpeakerId || gone(selectedSpeakerId, spks))) setSelectedSpeakerId(spks[0].deviceId);
    } catch {}
  }, [selectedCamId, selectedMicId, selectedSpeakerId]);

  useEffect(() => {
    if (!open) return;
    refreshDevices();
    refreshPermissionSnapshot();
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', refreshDevices);
    };
  }, [open, refreshDevices, refreshPermissionSnapshot]);

  /**
   * When the mic or camera in use is unplugged or taken away, its track fires "ended"
   * (track.stop() from our own code does not). Switch to the default device so the call keeps going.
   */
  const watchDeviceLoss = (stream: MediaStream, kind: 'audio' | 'video') => {
    const track = kind === 'audio' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
    if (!track) return;
    track.addEventListener('ended', () => {
      const ref = kind === 'audio' ? audioStreamRef : videoStreamRef;
      if (ref.current !== stream) return;
      onNoticeRef.current?.(
        kind === 'audio'
          ? i18n.t('calls:rtc.micLost')
          : i18n.t('calls:rtc.camLost'),
      );
      if (kind === 'audio') setSelectedMicId('');
      else setSelectedCamId('');
      const reacquire = kind === 'audio' ? acquireAudioRef.current : acquireVideoRef.current;
      window.setTimeout(() => {
        if (ref.current !== stream) return;
        reacquire?.('').catch(() => { /* no device left; acquire already reported it */ });
      }, 400);
    });
  };

  const stopStreamRef = (ref: React.MutableRefObject<MediaStream | null>) => {
    if (ref.current) {
      ref.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      ref.current = null;
    }
  };

  const stopAudioMeter = useCallback(() => {
    if (analyserRafRef.current) {
      cancelAnimationFrame(analyserRafRef.current);
      analyserRafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => { /* already closed */ });
      audioCtxRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const startAudioMeter = useCallback(
    (stream: MediaStream) => {
      stopAudioMeter();
      try {
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx();
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => { /* autoplay policy may reject resume */ });
        }
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        audioCtxRef.current = ctx;
        const data = new Uint8Array(analyser.frequencyBinCount);

        const tick = () => {
          analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i];
          const avg = Math.min(100, Math.round((sum / data.length) * 1.6));
          setAudioLevel(avg);
          analyserRafRef.current = requestAnimationFrame(tick);
        };
        analyserRafRef.current = requestAnimationFrame(tick);
      } catch {}
    },
    [stopAudioMeter],
  );

  const syncTrackToSfu = useCallback((kind: 'audio' | 'video', track: MediaStreamTrack | null) => {
    sfuQueueRef.current = sfuQueueRef.current
      .then(async () => {
        const room = sfuRoomRef.current;
        const lk = sfuModuleRef.current;
        if (!room || !lk) return;
        const current = sfuPubsRef.current.get(kind);
        if (current?.track) {
          if (track && current.track.mediaStreamTrack === track) return;
          await room.localParticipant.unpublishTrack(current.track, false);
          sfuPubsRef.current.delete(kind);
        }
        if (!track) return;
        const isScreen = kind === 'video' && screenStreamRef.current?.getVideoTracks()[0] === track;
        const source = kind === 'audio' ? lk.Track.Source.Microphone : isScreen ? lk.Track.Source.ScreenShare : lk.Track.Source.Camera;
        const pub = await room.localParticipant.publishTrack(track, { source });
        if (kind === 'audio' && !track.enabled) await pub.mute();
        sfuPubsRef.current.set(kind, pub);
      })
      .catch((err) => console.warn('SFU publish failed', err));
  }, []);

  const syncTrackToPeers = useCallback((kind: 'audio' | 'video', track: MediaStreamTrack | null) => {
    if (sfuRoomRef.current) syncTrackToSfu(kind, track);
    for (const entry of peersRef.current.values()) {
      const sender = entry.pc.getSenders().find((s) => s.track?.kind === kind);
      if (sender) {
        sender.replaceTrack(track).catch(() => { /* peer closed before replaceTrack */ });
      } else if (track) {
        const stream = kind === 'audio' ? audioStreamRef.current : screenStreamRef.current || videoStreamRef.current;
        if (stream) entry.pc.addTrack(track, stream);
      }
    }
  }, [syncTrackToSfu]);

  const flushPeerRelayStats = useCallback(
    async (
      entry: { pc: RTCPeerConnection; reportedRelaySent?: number; reportedRelayRecv?: number } | undefined,
      activeHuddleId: string | null,
    ) => {
      if (!entry || !entry.pc || typeof entry.pc.getStats !== 'function') return;
      try {
        const stats = await entry.pc.getStats();
        let totalRelaySent = 0;
        let totalRelayRecv = 0;
        const candidates = new Map<string, any>();
        stats.forEach((rep: any) => {
          if (rep.type === 'local-candidate' || rep.type === 'remote-candidate') {
            candidates.set(rep.id, rep);
          }
        });
        stats.forEach((rep: any) => {
          if (rep.type !== 'candidate-pair') return;
          const localC = candidates.get(rep.localCandidateId);
          const remoteC = candidates.get(rep.remoteCandidateId);
          const isRelay = localC?.candidateType === 'relay' || remoteC?.candidateType === 'relay';
          if (isRelay) {
            totalRelaySent += Number(rep.bytesSent || 0);
            totalRelayRecv += Number(rep.bytesReceived || 0);
          }
        });
        const deltaSent = Math.max(0, totalRelaySent - Number(entry.reportedRelaySent || 0));
        const deltaRecv = Math.max(0, totalRelayRecv - Number(entry.reportedRelayRecv || 0));
        if (deltaSent + deltaRecv > 0) {
          entry.reportedRelaySent = totalRelaySent;
          entry.reportedRelayRecv = totalRelayRecv;
          await api.reportRtcRelayUsage({
            huddle_id: activeHuddleId,
            bytes_sent: deltaSent,
            bytes_received: deltaRecv,
          });
        }
      } catch {
        // stats closed mid-read
      }
    },
    [],
  );

  const syncRemoteList = useCallback(() => {
    setRemoteStreams((prev) => {
      const stateByPeer = new Map(prev.map((p) => [p.peerId, p]));
      const mesh = Array.from(peersRef.current.entries()).map(([peerId, item]) => ({
        peerId,
        userId: item.userId,
        name: item.name,
        stream: item.stream,
        muted: stateByPeer.get(peerId)?.muted,
        camOn: stateByPeer.get(peerId)?.camOn,
        screenOn: stateByPeer.get(peerId)?.screenOn,
      }));
      const sfu = Array.from(sfuPeersRef.current.entries()).map(([peerId, item]) => ({
        peerId,
        userId: item.userId,
        name: item.name,
        stream: item.stream,
        muted: item.muted,
        camOn: item.camOn,
        screenOn: item.screenOn,
      }));
      return [...mesh, ...sfu];
    });
  }, []);

  const connectSfu = useCallback(
    async (roomHuddleId: string, isActive: () => boolean) => {
      const lk = await import('livekit-client');
      const grant = await api.getSfuToken(roomHuddleId);
      if (!isActive()) return;
      sfuModuleRef.current = lk;
      const room = new lk.Room({ adaptiveStream: true, dynacast: true });

      const peerFor = (participant: { identity: string; name?: string }) => {
        let entry = sfuPeersRef.current.get(participant.identity);
        if (!entry) {
          entry = { userId: participant.identity, name: participant.name || participant.identity, stream: new MediaStream(), muted: true, camOn: false, screenOn: false };
          sfuPeersRef.current.set(participant.identity, entry);
        }
        return entry;
      };
      const refreshFlags = (participant: any) => {
        const entry = peerFor(participant);
        const mic = participant.getTrackPublication(lk.Track.Source.Microphone);
        const cam = participant.getTrackPublication(lk.Track.Source.Camera);
        const screen = participant.getTrackPublication(lk.Track.Source.ScreenShare);
        entry.muted = !mic || mic.isMuted;
        entry.camOn = Boolean(cam && !cam.isMuted);
        entry.screenOn = Boolean(screen && !screen.isMuted);
      };

      room
        .on(lk.RoomEvent.ParticipantConnected, (participant) => {
          peerFor(participant);
          syncRemoteList();
        })
        .on(lk.RoomEvent.TrackSubscribed, (track, _pub, participant) => {
          const entry = peerFor(participant);
          if (!entry.stream.getTracks().includes(track.mediaStreamTrack)) entry.stream.addTrack(track.mediaStreamTrack);
          refreshFlags(participant);
          syncRemoteList();
        })
        .on(lk.RoomEvent.TrackUnsubscribed, (track, _pub, participant) => {
          const entry = sfuPeersRef.current.get(participant.identity);
          if (entry) entry.stream.removeTrack(track.mediaStreamTrack);
          refreshFlags(participant);
          syncRemoteList();
        })
        .on(lk.RoomEvent.TrackMuted, (_pub, participant) => {
          if (participant.identity === room.localParticipant.identity) return;
          refreshFlags(participant);
          syncRemoteList();
        })
        .on(lk.RoomEvent.TrackUnmuted, (_pub, participant) => {
          if (participant.identity === room.localParticipant.identity) return;
          refreshFlags(participant);
          syncRemoteList();
        })
        .on(lk.RoomEvent.ParticipantDisconnected, (participant) => {
          sfuPeersRef.current.delete(participant.identity);
          syncRemoteList();
        })
        .on(lk.RoomEvent.Reconnecting, () => onNoticeRef.current?.(i18n.t('calls:rtc.sfuReconnecting')))
        .on(lk.RoomEvent.Disconnected, (reason) => {
          if (sfuRoomRef.current !== room) return;
          sfuRoomRef.current = null;
          sfuPeersRef.current.clear();
          sfuPubsRef.current.clear();
          syncRemoteList();
          if (reason !== lk.DisconnectReason.CLIENT_INITIATED) {
            const msg = i18n.t('calls:rtc.sfuDisconnected');
            setLastError(msg);
            onNoticeRef.current?.(msg);
          }
        });

      await room.connect(grant.url, grant.token, { autoSubscribe: true });
      if (!isActive()) {
        await room.disconnect();
        return;
      }
      sfuRoomRef.current = room;
      room.remoteParticipants.forEach((participant) => {
        peerFor(participant);
        refreshFlags(participant);
      });
      syncRemoteList();
      const audioTrack = audioStreamRef.current?.getAudioTracks()[0] || null;
      const videoTrack = screenStreamRef.current?.getVideoTracks()[0] || videoStreamRef.current?.getVideoTracks()[0] || null;
      if (audioTrack) syncTrackToSfu('audio', audioTrack);
      if (videoTrack) syncTrackToSfu('video', videoTrack);
    },
    [syncRemoteList, syncTrackToSfu],
  );

  const createPeerConnection = useCallback(
    (peerId: string, userId: string, name: string, roomHuddleId: string) => {
      const existing = peersRef.current.get(peerId);
      if (existing) return existing.pc;

      const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      const remoteStream = new MediaStream();
      peersRef.current.set(peerId, { pc, userId, name, stream: remoteStream });

      if (audioStreamRef.current) {
        audioStreamRef.current.getAudioTracks().forEach((t) => pc.addTrack(t, audioStreamRef.current!));
      }
      const activeVid = screenStreamRef.current || videoStreamRef.current;
      if (activeVid) {
        activeVid.getVideoTracks().forEach((t) => pc.addTrack(t, activeVid));
      }

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          emitWs('rtc:ice-candidate', {
            huddleId: roomHuddleId,
            targetPeerId: peerId,
            candidate: ev.candidate.toJSON(),
          });
        }
      };

      pc.ontrack = (ev) => {
        const incoming = ev.streams[0];
        if (incoming) {
          incoming.getTracks().forEach((tr) => {
            if (!remoteStream.getTracks().some((t) => t.id === tr.id)) {
              remoteStream.addTrack(tr);
            }
          });
        } else {
          remoteStream.addTrack(ev.track);
        }
        syncRemoteList();
      };

      // Auto-reconnect: if the network drops, the side that sent the first offer restarts ICE
      // (after 3s of "disconnected", at once on "failed"); give up after 30s without recovery.
      let restartTimer: ReturnType<typeof setTimeout> | undefined;
      let giveUpTimer: ReturnType<typeof setTimeout> | undefined;
      const clearRecoveryTimers = () => {
        if (restartTimer) clearTimeout(restartTimer);
        if (giveUpTimer) clearTimeout(giveUpTimer);
        restartTimer = undefined;
        giveUpTimer = undefined;
      };
      const restartIceNow = async () => {
        const entry = peersRef.current.get(peerId);
        if (!entry || entry.pc !== pc || pc.signalingState === 'closed' || !entry.isOfferer) return;
        try {
          if (typeof pc.restartIce === 'function') pc.restartIce();
          const offer = await pc.createOffer({ iceRestart: true });
          await pc.setLocalDescription(offer);
          emitWs('rtc:offer', { huddleId: roomHuddleId, targetPeerId: peerId, sdp: offer });
        } catch (err) {
          console.warn('ICE restart failed', err);
        }
      };
      pc.oniceconnectionstatechange = () => {
        const st = pc.iceConnectionState;
        if (st === 'connected' || st === 'completed') {
          clearRecoveryTimers();
          return;
        }
        if (st === 'disconnected' || st === 'failed') {
          if (restartTimer) clearTimeout(restartTimer);
          restartTimer = setTimeout(() => { void restartIceNow(); }, st === 'failed' ? 0 : 3000);
          if (!giveUpTimer) {
            giveUpTimer = setTimeout(() => {
              const entry = peersRef.current.get(peerId);
              if (entry && entry.pc === pc && !['connected', 'completed'].includes(pc.iceConnectionState)) {
                pc.close();
                peersRef.current.delete(peerId);
                syncRemoteList();
                onNoticeRef.current?.(i18n.t('call.reconnectFailed', { name: entry.name }));
              }
            }, 30000);
          }
        }
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'closed') {
          clearRecoveryTimers();
          const closedEntry = peersRef.current.get(peerId);
          if (closedEntry?.pc === pc) {
            void flushPeerRelayStats(closedEntry, roomHuddleId);
            peersRef.current.delete(peerId);
            syncRemoteList();
          }
        }
      };

      syncRemoteList();
      return pc;
    },
    [syncRemoteList, flushPeerRelayStats],
  );

  // Join & maintain WebRTC signaling mesh when room is open
  useEffect(() => {
    if (!open || !huddleId) return;
    let active = true;
    let useSfu = false;

    api
      .getRtcConfig()
      .then((cfg) => {
        if (!active) return;
        if (Array.isArray(cfg?.iceServers) && cfg.iceServers.length > 0) {
          iceServersRef.current = cfg.iceServers;
        }
        if (cfg?.relay_quota_exceeded && !cfg?.sfu_enabled) {
          onNoticeRef.current?.(cfg.relay_notice || i18n.t('calls:relayQuotaExceeded'));
        }
        useSfu = Boolean(cfg?.sfu_enabled);
      })
      .catch((err: unknown) => { console.warn('ice servers fetch failed', err); })
      .finally(() => {
        if (!active) return;
        if (!useSfu) {
          emitWs('rtc:join', { huddleId });
          return;
        }
        connectSfu(huddleId, () => active).catch((err: unknown) => {
          if (!active) return;
          console.warn('SFU connect failed, using direct connections', err);
          onNoticeRef.current?.(i18n.t('calls:rtc.sfuConnectFailed'));
          emitWs('rtc:join', { huddleId });
        });
      });

    const statsInterval = window.setInterval(() => {
      for (const entry of peersRef.current.values()) {
        void flushPeerRelayStats(entry, huddleId);
      }
    }, 60_000);

    const onRtcEvent = async (ev: Event) => {
      const { type, payload } = (ev as CustomEvent).detail || {};
      const evHuddleId = payload?.huddleId || payload?.huddle_id;
      if (!payload || evHuddleId !== huddleId) return;

      if (type === 'rtc:peers') {
        const peers = Array.isArray(payload.peers) ? payload.peers : [];
        for (const p of peers) {
          try {
            const pc = createPeerConnection(p.peerId, p.userId, p.name, huddleId);
            const entry = peersRef.current.get(p.peerId);
            if (entry) entry.isOfferer = true;
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            emitWs('rtc:offer', { huddleId, targetPeerId: p.peerId, sdp: offer });
          } catch {}
        }
      } else if (type === 'rtc:peer-joined') {
        createPeerConnection(payload.peerId, payload.userId, payload.name, huddleId);
      } else if (type === 'rtc:peer-left') {
        const entry = peersRef.current.get(payload.peerId);
        if (entry) {
          void flushPeerRelayStats(entry, huddleId);
          entry.pc.close();
          peersRef.current.delete(payload.peerId);
          syncRemoteList();
        }
      } else if (type === 'rtc:offer') {
        try {
          const pc = createPeerConnection(payload.fromPeerId, payload.fromUserId, payload.fromName, huddleId);
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          emitWs('rtc:answer', { huddleId, targetPeerId: payload.fromPeerId, sdp: answer });
        } catch {}
      } else if (type === 'rtc:answer') {
        const entry = peersRef.current.get(payload.fromPeerId);
        if (entry && payload.sdp) {
          entry.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp)).catch(() => { /* stale SDP */ });
        }
      } else if (type === 'rtc:ice-candidate') {
        const entry = peersRef.current.get(payload.fromPeerId);
        if (entry && payload.candidate) {
          entry.pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => { /* stale ICE candidate */ });
        }
      } else if (type === 'rtc:media-state') {
        setRemoteStreams((prev) =>
          prev.map((p) =>
            p.peerId === payload.peerId
              ? { ...p, muted: payload.muted, camOn: payload.camOn, screenOn: payload.screenOn }
              : p,
          ),
        );
      } else if (type === 'rtc:room-full' || type === 'huddle:expired') {
        const reason =
          payload.error ||
          payload.reason ||
          (type === 'rtc:room-full'
            ? i18n.t('calls:roomFullMesh', { max: Number(payload.maxParticipants || 5) })
            : i18n.t('calls:canCallAgain'));
        setLastError(reason);
        onNoticeRef.current?.(reason);
        onRoomClosedRef.current?.(reason);
      }
    };

    window.addEventListener('ekoflow:rtc-event', onRtcEvent);
    return () => {
      active = false;
      window.clearInterval(statsInterval);
      window.removeEventListener('ekoflow:rtc-event', onRtcEvent);
      emitWs('rtc:leave', { huddleId });
      for (const entry of peersRef.current.values()) {
        void flushPeerRelayStats(entry, huddleId);
        try {
          entry.pc.close();
        } catch {}
      }
      peersRef.current.clear();
      const room = sfuRoomRef.current;
      sfuRoomRef.current = null;
      sfuPeersRef.current.clear();
      sfuPubsRef.current.clear();
      if (room) void room.disconnect();
      setRemoteStreams([]);
    };
  }, [open, huddleId, createPeerConnection, syncRemoteList, flushPeerRelayStats, connectSfu]);

  // Adaptive video quality for 0-cost 5-user P2P Mesh (720p for 1-1, 480p@24fps for 3-5 peers)
  useEffect(() => {
    const track = videoStreamRef.current?.getVideoTracks?.()[0];
    if (!track || track.readyState !== 'live' || !track.applyConstraints) return;
    const isCrowd = remoteStreams.length >= 2;
    track
      .applyConstraints(
        isCrowd
          ? { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24 } }
          : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      )
      .catch(() => { /* AudioContext unsupported */ });
  }, [remoteStreams.length, camOn]);

  const acquireAudio = useCallback(
    async (deviceId = selectedMicId) => {
      if (window.ekoflowDesktop?.requestMediaPermission) {
        try {
          await window.ekoflowDesktop.requestMediaPermission('microphone');
        } catch {}
      }
      if (!navigator.mediaDevices?.getUserMedia || isPolicyBlocked('microphone')) {
        const msg = i18n.t('calls:rtc.micPolicy');
        setLastError(msg);
        onNotice(msg);
        setHasRealMic(false);
        return false;
      }
      stopStreamRef(audioStreamRef);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: deviceId
            ? { deviceId: { ideal: deviceId }, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
            : { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        audioStreamRef.current = stream;
        watchDeviceLoss(stream, 'audio');
        setHasRealMic(true);
        setLastError(null);
        startAudioMeter(stream);
        syncTrackToPeers('audio', stream.getAudioTracks()[0] || null);
        await refreshDevices();
        await refreshPermissionSnapshot();
        return true;
      } catch (err: any) {
        if (err?.name === 'OverconstrainedError') {
          try {
            const fallback = await navigator.mediaDevices.getUserMedia({ audio: true });
            audioStreamRef.current = fallback;
            watchDeviceLoss(fallback, 'audio');
            setHasRealMic(true);
            setLastError(null);
            startAudioMeter(fallback);
            syncTrackToPeers('audio', fallback.getAudioTracks()[0] || null);
            await refreshDevices();
            await refreshPermissionSnapshot();
            return true;
          } catch (e2: any) {
            const msg = classifyHardwareError(e2, 'mic');
            setLastError(msg);
            onNotice(msg);
          }
        } else {
          const msg = classifyHardwareError(err, 'mic');
          setLastError(msg);
          onNotice(msg);
        }
        setHasRealMic(false);
        await refreshPermissionSnapshot();
        return false;
      }
    },
    [selectedMicId, onNotice, refreshDevices, refreshPermissionSnapshot, startAudioMeter, syncTrackToPeers],
  );

  acquireAudioRef.current = acquireAudio;

  // Auto-acquire microphone when joining room unmuted
  useEffect(() => {
    if (!open || !huddleId || muted) return;
    if (!audioStreamRef.current) {
      acquireAudio().catch(() => { /* mic unavailable on auto join */ });
    }
  }, [open, huddleId, muted, acquireAudio]);

  const acquireVideo = useCallback(
    async (deviceId = selectedCamId) => {
      if (window.ekoflowDesktop?.requestMediaPermission) {
        try {
          await window.ekoflowDesktop.requestMediaPermission('camera');
        } catch {}
      }
      if (!navigator.mediaDevices?.getUserMedia || isPolicyBlocked('camera')) {
        const msg = i18n.t('calls:rtc.camPolicy');
        setLastError(msg);
        onNotice(msg);
        setHasRealCam(false);
        setLocalVideoStream(null);
        return false;
      }
      stopStreamRef(videoStreamRef);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: deviceId
            ? { deviceId: { ideal: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        });
        videoStreamRef.current = stream;
        watchDeviceLoss(stream, 'video');
        setLocalVideoStream(stream);
        setHasRealCam(true);
        setLastError(null);
        if (!screenStreamRef.current) {
          syncTrackToPeers('video', stream.getVideoTracks()[0] || null);
        }
        await refreshDevices();
        await refreshPermissionSnapshot();
        return true;
      } catch (err: any) {
        if (err?.name === 'OverconstrainedError') {
          try {
            const fallback = await navigator.mediaDevices.getUserMedia({ video: true });
            videoStreamRef.current = fallback;
            watchDeviceLoss(fallback, 'video');
            setLocalVideoStream(fallback);
            setHasRealCam(true);
            setLastError(null);
            if (!screenStreamRef.current) {
              syncTrackToPeers('video', fallback.getVideoTracks()[0] || null);
            }
            await refreshDevices();
            await refreshPermissionSnapshot();
            return true;
          } catch (e2: any) {
            const msg = classifyHardwareError(e2, 'camera');
            setLastError(msg);
            onNotice(msg);
          }
        } else {
          const msg = classifyHardwareError(err, 'camera');
          setLastError(msg);
          onNotice(msg);
        }
        setLocalVideoStream(null);
        setHasRealCam(false);
        await refreshPermissionSnapshot();
        return false;
      }
    },
    [selectedCamId, onNotice, refreshDevices, refreshPermissionSnapshot, syncTrackToPeers],
  );
  acquireVideoRef.current = acquireVideo;

  const toggleMic = useCallback(async () => {
    if (!huddleId) return;
    const prevMuted = muted;
    const nextMuted = !muted;
    if (!nextMuted && !audioStreamRef.current) {
      const ok = await acquireAudio();
      if (!ok) {
        setMuted(true);
        emitWs('rtc:media-state', { huddleId, muted: true, camOn, screenOn });
        try {
          await api.patchHuddleState(huddleId, { muted: true });
        } catch (err) {
          onNotice(err instanceof Error ? err.message : i18n.t('calls:rtc.micSyncFailed'));
        }
        return;
      }
    }
    setMuted(nextMuted);
    if (audioStreamRef.current) {
      audioStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = !nextMuted;
      });
    }
    const micPub = sfuPubsRef.current.get('audio');
    if (micPub) void (nextMuted ? micPub.mute() : micPub.unmute()).catch(() => { /* room closing */ });
    if (nextMuted) {
      setAudioLevel(0);
    } else if (audioStreamRef.current && !audioCtxRef.current) {
      startAudioMeter(audioStreamRef.current);
    }
    emitWs('rtc:media-state', { huddleId, muted: nextMuted, camOn, screenOn });
    try {
      await api.patchHuddleState(huddleId, { muted: nextMuted });
    } catch (err) {
      // Rollback optimistic mic toggle
      setMuted(prevMuted);
      if (audioStreamRef.current) {
        audioStreamRef.current.getAudioTracks().forEach((t) => {
          t.enabled = !prevMuted;
        });
      }
      if (prevMuted) setAudioLevel(0);
      emitWs('rtc:media-state', { huddleId, muted: prevMuted, camOn, screenOn });
      onNotice(err instanceof Error ? err.message : i18n.t('calls:rtc.micUpdateFailed'));
    }
  }, [huddleId, muted, camOn, screenOn, acquireAudio, startAudioMeter, onNotice]);

  const toggleCam = useCallback(async () => {
    if (!huddleId) return;
    const prevCam = camOn;
    const nextCam = !camOn;
    if (nextCam) {
      const ok = await acquireVideo();
      setCamOn(ok);
      emitWs('rtc:media-state', { huddleId, muted, camOn: ok, screenOn });
      try {
        await api.patchHuddleState(huddleId, { camOn: ok });
      } catch (err) {
        if (ok) {
          stopStreamRef(videoStreamRef);
          setLocalVideoStream(null);
          setHasRealCam(false);
          if (!screenStreamRef.current) syncTrackToPeers('video', null);
        }
        setCamOn(prevCam);
        emitWs('rtc:media-state', { huddleId, muted, camOn: prevCam, screenOn });
        onNotice(err instanceof Error ? err.message : i18n.t('calls:rtc.camUpdateFailed'));
      }
    } else {
      stopStreamRef(videoStreamRef);
      setLocalVideoStream(null);
      setHasRealCam(false);
      setCamOn(false);
      if (!screenStreamRef.current) syncTrackToPeers('video', null);
      emitWs('rtc:media-state', { huddleId, muted, camOn: false, screenOn });
      try {
        await api.patchHuddleState(huddleId, { camOn: false });
      } catch (err) {
        onNotice(err instanceof Error ? err.message : i18n.t('calls:rtc.camOffSyncFailed'));
      }
    }
  }, [huddleId, camOn, muted, screenOn, acquireVideo, syncTrackToPeers, onNotice]);

  const startScreenShare = useCallback(
    async (sourceId?: string, opts?: { withAudio?: boolean }) => {
      if (!huddleId) return false;
      if (window.ekoflowDesktop?.setPermission) {
        try {
          await window.ekoflowDesktop.setPermission('screen', 'granted');
        } catch (err) {
          onNotice(err instanceof Error ? err.message : i18n.t('calls:rtc.screenPermFailed'));
        }
      }
      if ((sourceId || opts?.withAudio) && window.ekoflowDesktop?.selectScreenSource) {
        await window.ekoflowDesktop.selectScreenSource({
          sourceId: sourceId || null,
          withSystemAudio: Boolean(opts?.withAudio),
        });
      }
      if (!(navigator.mediaDevices as any)?.getDisplayMedia || isPolicyBlocked('display-capture')) {
        const msg = i18n.t('calls:rtc.screenUnsupported');
        setLastError(msg);
        onNotice(msg);
        return false;
      }
      try {
        stopStreamRef(screenStreamRef);
        let stream: MediaStream;
        if (opts?.withAudio) {
          try {
            stream = await (navigator.mediaDevices as any).getDisplayMedia({ video: true, audio: true });
          } catch {
            stream = await (navigator.mediaDevices as any).getDisplayMedia({ video: true, audio: false });
          }
        } else {
          stream = await (navigator.mediaDevices as any).getDisplayMedia({ video: true, audio: false });
        }
        screenStreamRef.current = stream;
        setLocalScreenStream(stream);
        setHasRealScreen(true);
        setScreenOn(true);
        setLastError(null);
        const vidTrack = stream.getVideoTracks()[0];
        if (vidTrack) {
          syncTrackToPeers('video', vidTrack);
          vidTrack.addEventListener('ended', () => {
            stopStreamRef(screenStreamRef);
            setLocalScreenStream(null);
            setHasRealScreen(false);
            setScreenOn(false);
            const fallbackCam = videoStreamRef.current?.getVideoTracks()[0] || null;
            syncTrackToPeers('video', fallbackCam);
            api.patchHuddleState(huddleId, { screenOn: false }).catch((err: unknown) => {
              onNotice(err instanceof Error ? err.message : i18n.t('calls:rtc.screenStopSyncFailed'));
            });
          });
        }
        emitWs('rtc:media-state', { huddleId, muted, camOn, screenOn: true });
        try {
          await api.patchHuddleState(huddleId, { screenOn: true });
        } catch (err) {
          stopStreamRef(screenStreamRef);
          setLocalScreenStream(null);
          setHasRealScreen(false);
          setScreenOn(false);
          syncTrackToPeers('video', videoStreamRef.current?.getVideoTracks()[0] || null);
          emitWs('rtc:media-state', { huddleId, muted, camOn, screenOn: false });
          onNotice(err instanceof Error ? err.message : i18n.t('calls:rtc.screenSyncFailed'));
          return false;
        }
        return true;
      } catch (err: any) {
        const msg = classifyHardwareError(err, 'screen');
        setLastError(msg);
        onNotice(msg);
        setScreenOn(false);
        setHasRealScreen(false);
        setLocalScreenStream(null);
        return false;
      }
    },
    [huddleId, muted, camOn, onNotice, syncTrackToPeers],
  );

  const stopScreenShare = useCallback(() => {
    stopStreamRef(screenStreamRef);
    setLocalScreenStream(null);
    setHasRealScreen(false);
    setScreenOn(false);
    syncTrackToPeers('video', videoStreamRef.current?.getVideoTracks()[0] || null);
    if (huddleId) {
      emitWs('rtc:media-state', { huddleId, muted, camOn, screenOn: false });
      api.patchHuddleState(huddleId, { screenOn: false }).catch((err: unknown) => {
        onNotice(err instanceof Error ? err.message : i18n.t('calls:rtc.screenOffSyncFailed'));
      });
    }
  }, [huddleId, muted, camOn, syncTrackToPeers, onNotice]);

  const toggleScreen = useCallback(async () => {
    if (!huddleId) return;
    if (screenOn) {
      stopScreenShare();
    } else {
      await startScreenShare();
    }
  }, [huddleId, screenOn, startScreenShare, stopScreenShare]);

  const requestHardwarePermissions = useCallback(async () => {
    const micOk = await acquireAudio();
    const camOk = await acquireVideo();
    if (camOk) setCamOn(true);
    if (micOk) setMuted(false);
    return { camOk, micOk };
  }, [acquireAudio, acquireVideo]);

  const selectCamera = useCallback(
    async (deviceId: string) => {
      setSelectedCamId(deviceId);
      if (camOn) await acquireVideo(deviceId);
    },
    [camOn, acquireVideo],
  );

  const selectMicrophone = useCallback(
    async (deviceId: string) => {
      setSelectedMicId(deviceId);
      if (!muted) await acquireAudio(deviceId);
    },
    [muted, acquireAudio],
  );

  const stopRecording = useCallback(() => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {}
    }
  }, []);

  const startRecording = useCallback(() => {
    if (!huddleId || typeof MediaRecorder === 'undefined') {
      onNotice(i18n.t('calls:rtc.recUnsupported'));
      return;
    }
    const tracks: MediaStreamTrack[] = [];
    const vidSource = screenStreamRef.current || videoStreamRef.current;
    if (vidSource) tracks.push(...vidSource.getVideoTracks());
    if (audioStreamRef.current) tracks.push(...audioStreamRef.current.getAudioTracks());

    if (tracks.length === 0) {
      onNotice(i18n.t('calls:rtc.recNeedsMedia'));
      return;
    }

    try {
      const recStream = new MediaStream(tracks);
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
        ? 'video/webm;codecs=vp8,opus'
        : MediaRecorder.isTypeSupported('video/webm')
        ? 'video/webm'
        : '';
      const recorder = mimeType ? new MediaRecorder(recStream, { mimeType }) : new MediaRecorder(recStream);
      recordChunksRef.current = [];
      recordStartRef.current = Date.now();
      setRecordingSec(0);
      setIsRecording(true);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recordChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        setIsRecording(false);
        const durationSec = Math.max(1, Math.round((Date.now() - recordStartRef.current) / 1000));
        const blob = new Blob(recordChunksRef.current, { type: mimeType || 'video/webm' });
        recordChunksRef.current = [];
        if (blob.size > 0) {
          try {
            await api.uploadHuddleRecording(huddleId, blob, durationSec);
            onNotice(i18n.t('calls:rtc.recSaved'));
          } catch {
            onNotice(i18n.t('calls:rtc.recSaveFailed'));
          }
        }
      };

      recorder.start(1000);
      recorderRef.current = recorder;
      recordTimerRef.current = window.setInterval(() => {
        setRecordingSec(Math.round((Date.now() - recordStartRef.current) / 1000));
      }, 1000);
    } catch {
      onNotice(i18n.t('calls:rtc.recStartFailed'));
    }
  }, [huddleId, onNotice]);

  const cleanupAllMedia = useCallback(() => {
    stopRecording();
    stopAudioMeter();
    stopStreamRef(audioStreamRef);
    stopStreamRef(videoStreamRef);
    stopStreamRef(screenStreamRef);
    setLocalVideoStream(null);
    setLocalScreenStream(null);
    setHasRealCam(false);
    setHasRealMic(false);
    setHasRealScreen(false);
    setCamOn(false);
    setScreenOn(false);
    setMuted(false);
    setLastError(null);
  }, [stopAudioMeter, stopRecording]);

  return {
    cameras,
    microphones,
    speakers,
    selectedCamId,
    selectedMicId,
    selectedSpeakerId,
    selectCamera,
    selectMicrophone,
    setSelectedSpeakerId,
    refreshDevices,
    muted,
    camOn,
    screenOn,
    hasRealCam,
    hasRealMic,
    hasRealScreen,
    audioLevel,
    lastError,
    clearError,
    permissionState,
    refreshPermissionSnapshot,
    requestHardwarePermissions,
    localVideoStream,
    localScreenStream,
    audioStreamRef,
    videoStreamRef,
    screenStreamRef,
    remoteStreams,
    isRecording,
    recordingSec,
    startRecording,
    stopRecording,
    startScreenShare,
    stopScreenShare,
    toggleMic,
    toggleCam,
    toggleScreen,
    cleanupAllMedia,
  };
}
