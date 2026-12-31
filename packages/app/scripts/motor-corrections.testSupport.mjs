/**
 * Corrections retired from motor-corrections.mjs after thrustcurve.org fixed the rows on 30 and 31 December 2026.
 * The rules of the table are tested on these fixtures even when there are no active corrections.
 */
export const RETIRED_CORRECTIONS = [
  {
    motorId: '5f4294d200023100000000f5',
    manufacturer: 'Contrail',
    designation: 'J234-BG',
    fields: { length: { bad: 9122, good: 922 } },
    why: 'thrustcurve.org lists this 54 mm hybrid as 9,122 mm long, so no mount\'s length filter could '
      + 'offer it, and a design that loaded it anyway flew a nine-metre motor with its centre of gravity '
      + '4.56 m from its front. Its weights are the certification letter\'s own (1764 g total; the 450 g '
      + 'propellant figure is the letter\'s "Fuel Grain Weight") and are left as they are.',
    sources: [
      {
        by: 'Tripoli Motor Testing certification letter for the Contrail Rockets J234BG, January 22, 2007 '
          + '(H. Paul Holmes, TMT Chair), linked as "TMT Hybrid Motor Data" from the manufacturer\'s own '
          + 'motor chart, https://contrailrockets.com/master-motor-chart',
        url: 'https://contrailrockets.com/wp-content/uploads/2021/12/J234BG-1.pdf',
        says: 'Motor Designation J234BG; Metric Dimensions 54 X 922 MM; Total Weight 1764 g; Fuel Grain Weight '
          + '450 G; Total Impulse 1032.56 NS; Burn Time 4.3 seconds',
        states: { length: '922' },
        read: '2026-10-01',
      },
      {
        by: 'NAR Standards & Testing, Combined CAR/NAR/TRA Certified Rocket Motors List (prepared 2009 June 03)',
        url: 'http://blogs.nwic.edu/rocketteam/files/2011/10/NAR-TRACombinedMotorList.pdf',
        says: 'H | J234-P | Contrail | Dimensions (mm) 54 x 922 | Impulse (N-sec) 1033 | Propellant Mass 910cc | Tested By TRA',
        states: { length: '922' },
        read: '2026-10-01',
      },
    ],
  },
  {
    motorId: '63bb643e1d26f30004b4b077',
    manufacturer: 'AeroTech',
    designation: 'K62N',
    fields: { length: { bad: 274, good: 374.25 } },
    why: 'thrustcurve.org lists this 54 mm single-use motor as 274 mm long: 100 mm shorter than its certification '
      + 'letter measured it, and 84 mm shorter than its case alone by AeroTech\'s own drawing (14.104 in, 358.2 mm). '
      + 'The app put its centre of gravity, at half its length, 137 mm ahead of its aft end where it is 187 mm, and a '
      + 'mount with 274 to 374 mm of room for a motor was offered it. The NAR\'s combined list gives 54 x 375, the '
      + 'letter\'s length to the millimetre above, as it gives the H13ST-P\'s 213.39 mm as 214 and the J1265ST-14A\'s '
      + '397.27 as 398. Its other figures are the letter\'s (its 1,277 g loaded is the letter\'s 1,276.9) and are left '
      + 'as they are.',
    sources: [
      {
        by: 'Tripoli Motor Testing certification letter for the AeroTech K62N-P, December 6, 2022 (Alan C. Whitmore, '
          + 'TMT Chair; tested December 4, 2022), linked from the manufacturer\'s own certification page, '
          + 'https://www.rocketmotorparts.com/page/nar-tra-certification-docs',
        url: 'https://d3l66gvjdr7rqw.cloudfront.net/Templates/170652/myimages/k62n%20cert%20letter_1673060829432.pdf',
        says: 'Manufacturer\'s Designation K62N-P [single use, DMS]; Diameter 2.125″ 53.98 mm; Overall Length 14.734″ '
          + '374.25 mm; Loaded Mass 2.815 lb 1276.9 g; Propellant Mass 1.832 lb* 831 g*',
        states: { length: '374.25' },
        read: '2026-10-01',
      },
      {
        by: 'NAR Standards & Testing, "Combined CAR/NAR/TRA Certified Rocket Motors List", page 18 of 28 (printed '
          + 'August 12, 2026), the PDF https://www.nar.org/CertifiedMotorListing links',
        url: 'https://www.nar.org/docs.ashx?id=1468138',
        says: 'S | K62N-P | AeroTech | Dimensions (mm) 54 x 375 | Impulse (N-sec) 1438.5 | Propellant Mass (g) 831 | '
          + 'Tested By TRA',
        states: { length: '375' },
        read: '2026-10-01',
      },
      {
        by: 'RCS Rocket Motor Components (AeroTech), drawing 116200 "K62N-P DMS™ Motor Assembly", rev. A, first release '
          + '12/7/22, linked as "K62N-P" from https://www.rocketmotorparts.com/page/single-use-motor-designs: the case '
          + 'alone, so a floor under the motor\'s length, not the length',
        url: 'https://d3l66gvjdr7rqw.cloudfront.net/Templates/170652/myimages/k62n-p%20rcs%20assembly_1670429681665.pdf',
        says: 'FIBERGLASS CASE, THIN (2.125" O.D. X 14.104"); 54MM PHENOLIC LINER, 1.982" O.D. X 12.832" LONG; PROP '
          + 'GRAIN (1.87" O.D. X 12.362" CAP TUBE) 8223AL',
        read: '2026-10-01',
      },
    ],
  },
  {
    motorId: '5f5e57811e865c0004c955d8',
    manufacturer: 'AeroTech',
    designation: 'F52C',
    fields: { maxThrustN: { bad: 74.57, good: 64.33 } },
    restores: 'On 30 December 2026 thrustcurve.org entered 74.57 N because we had asked for it, from an undated draft of the '
      + 'letter. This puts back what it listed before. Retire the entry when thrustcurve.org has done the same.',
    why: 'Tripoli\'s final certification letter, dated September 14, 2020, gives 64.33 N. Every thrust figure in the draft '
      + 'is 1.159 times the final one. The flown samples are unchanged.',
    sources: [
      {
        by: 'Tripoli Motor Testing Division, certification letter F52C, dated September 14, 2020, signed Alan C. Whitmore',
        url: 'https://www.thrustcurve.org/motors/cert/6b22bb214a5c9f5ec110b810/F52C_cert_letter.pdf',
        says: 'Total Impulse 66.20 N.s; Max Impulse 64.33 N; Average Impulse 52.65 N',
        states: { maxThrustN: '64.33' },
        read: '2026-12-30',
      },
    ],
  },
  {
    motorId: '5f5e58171e865c0004c955f8',
    manufacturer: 'AeroTech',
    designation: 'H13ST',
    fields: { maxThrustN: { bad: 50.42, good: 43.51 } },
    restores: 'On 30 December 2026 thrustcurve.org entered 50.42 N because we had asked for it, from an undated draft of the '
      + 'letter. This puts back what it listed before. Retire the entry when thrustcurve.org has done the same.',
    why: 'Tripoli\'s final certification letter, dated September 14, 2020, gives 43.51 N. Every thrust figure in the draft '
      + 'is 1.159 times the final one. The flown samples are unchanged.',
    sources: [
      {
        by: 'Tripoli Motor Testing Division, certification letter H13ST, dated September 14, 2020, signed Alan C. Whitmore',
        url: 'https://www.thrustcurve.org/motors/cert/6b22bb224a5c9f5ec110b816/H13ST_cert_letter.pdf',
        says: 'Total Impulse 211.19 N.s; Max Impulse 43.51 N; Average Impulse 13.89 N',
        states: { maxThrustN: '43.51' },
        read: '2026-12-30',
      },
    ],
  },
];
export const retired = (designation) => RETIRED_CORRECTIONS.find((c) => c.designation === designation);
