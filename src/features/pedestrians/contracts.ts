export type ResidentStage =
  | 'choosing'
  | 'walking-to-stop'
  | 'curb-wait'
  | 'crossing'
  | 'waiting'
  | 'riding'
  | 'walking-to-destination'
  | 'arrived'
  | 'inside-building'
  | 'unreachable';
export type TravelMode = 'walk' | 'bus';
export type ResidentPurpose = 'home' | 'work' | 'park';
