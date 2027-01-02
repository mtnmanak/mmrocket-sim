/**
 * Which thrust curves are scaled to their motor's listed total impulse, and which are not (Tier 0 row 227, Eric, 2026-12-29).
 *
 * The rule, by how far the curve a file flies is from the listed total:
 *  - up to 1 %: flown as it is;
 *  - 1 to 10 %: scaled to the listed total, unless the motor is in HELD_TOTALS;
 *  - more than 10 %: scaled only when the motor is in CONFIRMED_TOTALS.
 *  - more than 3 % and the file's own propellant mass is off from the catalogue's in the same direction by 0.5 to 1.5 times as
 *    much: the file describes another loading (an older M1780NT that a design names by its digest), so it is flown as it is,
 *    unless the motor is in CONFIRMED_TOTALS.
 * The last step also covers motors that a weekly refresh brings in: a typing error in a new record can move a flight by 10 % at most.
 *
 * EACH ENTRY HOLDS THE LISTED TOTAL IT WAS JUDGED AGAINST. When the catalogue's figure changes, the entry no longer applies.
 * Evidence: every motor more than 1 % off (312 of 1,075, app data of v0.286) against the combined CAR/NAR/TRA list printed
 * 3 June 2009, 105 of AeroTech's certification letters and test reports, and the impulse that Cesaroni and West Coast Hybrids
 * write in the designation. AeroTech's Master Motor Matrix of 19 December 2024 repeats wrong listed totals (J1799N), so it
 * confirms nothing by itself. NAR reports print a round nominal value beside the measured one: the measured one counts. thrustcurve.org is never a source for itself.
 *
 * Scaled on purpose although a letter is nearer the curve: H128W, H180W, H238T, H97J, I357T, I161W (letters of 1997 and 1998,
 * a later test in the 2009 list, and flights that agree with the later one), Apogee E6 and F10 (AeroTech letters of 1995; the
 * 2009 list has Apogee's own 37.8 and 74.3), H13ST (an undated draft letter that the maker's page and the NAR's list contradict:
 * aerotech-certified.test.mjs), K550W (list 1,568 N·s: scaling brings the curve nearer to it).
 *
 * Browser-safe: no imports.
 */

/** Raise this whenever the rule or an entry below changes: motors stored in a session are then decided again. */
export const CURVE_IMPULSE_POLICY = 2;

/** No document backs the listed total although one exists, or a document backs the curve: the file is flown as it is. */
export const HELD_TOTALS = Object.freeze({
  '5f4294d20002310000000025': { motor: "AeroTech E6", listedNs: 40, evidence: "NAR test report of 24 June 1995: 38.67 N·s measured; 40 is the nominal value" },
  '5f4294d2000231000000003d': { motor: "AeroTech F23-RCW-SK", listedNs: 70, evidence: "NAR test report of 16 April 1994: 67.44 N·s measured; 70 is the nominal value" },
  '5f4294d200023100000003f9': { motor: "AeroTech G125T", listedNs: 128, evidence: "Tripoli letter, tested 3 November 2013: 124.81 N·s" },
  '5f4294d20002310000000214': { motor: "AeroTech G76G", listedNs: 118, evidence: "NAR test report of 25 May 2008: 115 N·s" },
  '5f4294d2000231000000008c': { motor: "AeroTech H210R", listedNs: 215.41, evidence: "NAR test report of 6 May 2001: 209.67 N·s measured" },
  '5f4294d2000231000000008e': { motor: "AeroTech H220T", listedNs: 220, evidence: "NAR test report of 6 July 1996: 215.41 N·s measured; 220 is the nominal value" },
  '5f4294d20002310000000093': { motor: "AeroTech H268R", listedNs: 320, evidence: "NAR test report of 3 June 2001: 311.48 N·s measured; 320 is the nominal value" },
  '5f4294d20002310000000456': { motor: "AeroTech H550ST", listedNs: 320, evidence: "Tripoli letter, tested 28 June 2014: 312.06 N·s" },
  '5f4294d200023100000003fa': { motor: "AeroTech HP-H115DM", listedNs: 172, evidence: "Tripoli letter, tested 29 November 2013: 176.52 N·s" },
  '5f4294d200023100000001eb': { motor: "AeroTech I117FJ", listedNs: 361, evidence: "Tripoli letter, tested 9 July 2007: 364.9 N·s" },
  '5f4294d200023100000001cf': { motor: "AeroTech J1799N", listedNs: 1214.8, evidence: "Tripoli letter, tested 30 July 2010: 1,066.11 N·s" },
  '5f4294d200023100000001ec': { motor: "AeroTech J250FJ", listedNs: 731, evidence: "Tripoli letter, tested 9 July 2007: 711.59 N·s" },
  '5f4294d2000231000000010d': { motor: "AeroTech J350W", listedNs: 700, evidence: "Tripoli letter of 12 November 2002 (large core): 670.1 N·s" },
  '5f4294d20002310000000458': { motor: "AeroTech J435WS", listedNs: 742.77, evidence: "Tripoli letter, tested 3 May 2018: 774.1 N·s" },
  '5f4294d20002310000000459': { motor: "AeroTech J520W", listedNs: 671.3, evidence: "AeroTech's motor matrix 730.6" },
  '5f4294d20002310000000129': { motor: "AeroTech J800T", listedNs: 1229.11, evidence: "2009 list: 1,295 N·s" },
  '5f4294d20002310000000309': { motor: "AeroTech J99N", listedNs: 945.2, evidence: "Tripoli letter, tested 14 August 2020: 935.24 N·s" },
  '5f4294d20002310000000132': { motor: "AeroTech K250W", listedNs: 2353, evidence: "Tripoli letter, tested 27 May 2001, and the 2009 list: 2,484 N·s" },
  '5f4294d20002310000000149': { motor: "AeroTech K560W", listedNs: 2417, evidence: "Tripoli letter, tested 18 July 1998, and the 2009 list: 2,510.5 N·s" },
  '5f4294d200023100000001ef': { motor: "AeroTech K828FJ", listedNs: 2120, evidence: "Tripoli letter, tested 9 July 2007: 2,052.15 N·s" },
  '5f4294d20002310000000213': { motor: "AeroTech M2100G", listedNs: 7802, evidence: "Tripoli letter, tested 8 March 2008: 7,686 N·s" },
  '5f4294d2000231000000027f': { motor: "AMW SK-98-17500", listedNs: 11939.73, evidence: "the maker's curve, and the listed average thrust times burn time, agree with the file; the 2009 list has the listed total; asked at thrustcurve.org on 2026-12-29" },
  '5f4294d20002310000000063': { motor: "Cesaroni 117G69-14A", listedNs: 121.1, evidence: "2009 list 128.8, 2009 list 117.15, its designation says 117" },
  '5f4294d2000231000000005d': { motor: "Cesaroni 134G60-14A", listedNs: 134.2, evidence: "2009 list 139.4, its designation says 134" },
  '5f4294d20002310000000236': { motor: "Cesaroni 266H125-12A", listedNs: 285.6, evidence: "2009 list 265.6, its designation says 266" },
  '5f4294d2000231000000025c': { motor: "Cesaroni 396I195-16A", listedNs: 369.2, evidence: "2009 list 396.2, its designation says 396" },
  '5f4294d200023100000003c3': { motor: "Cesaroni 518I165-17A", listedNs: 512.2, evidence: "its designation says 518" },
  '5f4294d200023100000002e0': { motor: "Cesaroni 6438M1300-P", listedNs: 6738.2, evidence: "its designation says 6438" },
  '5f4294d20002310000000084': { motor: "Contrail H141-PVC", listedNs: 247, evidence: "2009 list 241" },
  '5f4294d20002310000000097': { motor: "Contrail H303-PVC", listedNs: 172, evidence: "2009 list 170" },
  '5f4294d2000231000000016c': { motor: "Ellis L330", listedNs: 2972.57, evidence: "2009 list 2856" },
  '5f4294d2000231000000000b': { motor: "Estes A8", listedNs: 2.5, evidence: "NAR data sheet, tested 25 March 1995: 2.32 N·s measured; 2.50 is the nominal value" },
  '5f4294d20002310000000104': { motor: "Hypertek 440CC172JFX-J295FX", listedNs: 998.8, evidence: "2009 list 655" },
  '5f4294d200023100000001e0': { motor: "KBA M2900R", listedNs: 5290, evidence: "2009 list: 7,310 N·s" },
  '5f4294d200023100000002ac': { motor: "Loki I316-SF", listedNs: 408.58, evidence: "2009 list 432.2" },
  '629ee8bae0d045000403682e': { motor: "Quest F41W", listedNs: 47.65, evidence: "AeroTech's motor matrix 45.4" },
  '5f4294d20002310000000077': { motor: "RATT H70", listedNs: 207.5, evidence: "2009 list 204.3" },
  '5f4294d200023100000000a1': { motor: "RATT I90L", listedNs: 485.2, evidence: "2009 list 493.8" },
  '5f4294d20002310000000044': { motor: "Roadrunner F35", listedNs: 78, evidence: "2009 list 76.5" },
  '5f4294d2000231000000004c': { motor: "Roadrunner F60", listedNs: 77, evidence: "2009 list 75.9" },
  '5f4294d2000231000000006a': { motor: "Roadrunner G80", listedNs: 108, evidence: "2009 list 105.7" },
  '5f4294d20002310000000220': { motor: "SkyR J263G", listedNs: 1248, evidence: "2009 list: 844 N·s; the listed 1,248 is another motor's" },
  '5f4294d2000231000000007d': { motor: "WCH 246H100-P", listedNs: 266, evidence: "2009 list 247, its designation says 246" },
});

/** A document states the listed total: scaled also when more than 10 % off, or when the file looks like another loading. */
export const CONFIRMED_TOTALS = Object.freeze({
  // thrustcurve.org changed the propellant weights of these two on 1 January 2027 (H123W 128.7 to 122 g, J570W 535.8 to 524 g).
  // Without an entry the difference to the file's propellant would read as another loading, and the curve would fly unscaled.
  '5f4294d20002310000000080': { motor: "AeroTech H123W", listedNs: 223.6, evidence: "2009 list 223.6" },
  '5f4294d20002310000000126': { motor: "AeroTech J570W", listedNs: 973.1, evidence: "Tripoli letter, tested 9 August 2003: 973.1 N·s" },
  '5f4294d200023100000000b2': { motor: "Cesaroni 382I170-14A", listedNs: 382, evidence: "2009 list 382, its designation says 382" },
  '5f4294d20002310000000064': { motor: "AeroTech G75J", listedNs: 135.6, evidence: "2009 list 135.6" },
  '5f4294d2000231000000019a': { motor: "AeroTech M845H", listedNs: 6159, evidence: "2009 list 6159" },
  '5f4294d20002310000000049': { motor: "AeroTech F50T", listedNs: 76.83, evidence: "NAR test report of 3 September 1995: 76.83 N·s" },
  '5f4294d2000231000000044d': { motor: "AeroTech M6000ST", listedNs: 8247.1, evidence: "AeroTech's motor matrix 8247.1, certification letter 8247.1" },
  '5f4294d200023100000000bf': { motor: "Ellis I230", listedNs: 540, evidence: "2009 list 540" },
  '5f4294d200023100000000fc': { motor: "Ellis J270", listedNs: 648.5, evidence: "2009 list 649" },
  '5f4294d20002310000000109': { motor: "Ellis J330", listedNs: 737.8, evidence: "2009 list 738" },
  '5f4294d200023100000000bd': { motor: "Hypertek 300CC125J2-I222", listedNs: 519, evidence: "2009 list 519" },
  '5f4294d2000231000000012f': { motor: "Hypertek 835CC125J-K240", listedNs: 1292, evidence: "2009 list: 1,292 N·s" },
  '5f4294d2000231000000023e': { motor: "Loki J320-LR", listedNs: 720.88, evidence: "2009 list 721" },
  '5f4294d200023100000000e5': { motor: "PP 664NS-J140", listedNs: 664, evidence: "2009 list 664" },
  '5f4294d20002310000000002': { motor: "Quest MICRO_MAXX", listedNs: 0.135, evidence: "NAR data sheet, tested 16 November 2008: 0.1354 N·s" },
  '5f4294d20002310000000202': { motor: "WCH 1988K460-P", listedNs: 1988, evidence: "2009 list 1988, its designation says 1988" },
});
