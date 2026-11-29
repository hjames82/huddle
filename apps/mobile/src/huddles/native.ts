import { NativeModules, Platform } from 'react-native';
import Constants, { ExecutionEnvironment } from 'expo-constants';

/**
 * huddles: LiveKit's React Native SDK needs native WebRTC code, which Expo Go doesn't have.
 * Huddles only appear in a development or store build (see README → Huddles); in Expo Go the
 * app runs normally with huddles hidden. The SDK is required lazily so Expo Go never loads it.
 */
export function huddlesSupported(): boolean {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return false;
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return false; // Expo Go
  return !!NativeModules.WebRTCModule;
}

type LiveKitRN = typeof import('@livekit/react-native');
type LiveKitClient = typeof import('livekit-client');
let rn: LiveKitRN | null = null;

/** @livekit/react-native (globals registered once). Only call when huddlesSupported(). */
export function liveKitRN(): LiveKitRN {
  if (!rn) {
    rn = require('@livekit/react-native') as LiveKitRN;
    rn.registerGlobals();
  }
  return rn;
}

/** livekit-client, after the React Native globals (WebRTC, crypto, streams) are in place. */
export function liveKitClient(): LiveKitClient {
  liveKitRN();
  return require('livekit-client') as LiveKitClient;
}
