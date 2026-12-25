import type { Book } from '../book';
import { forEachObject, textOf } from '../records';
import type { Reporter } from '../report';

const codes = (text: string): ReadonlySet<string> => new Set(text.trim().split(/\s+/));

/** ISO 4217, with codes that were withdrawn: an old security keeps the currency it was sold in. */
const CURRENCIES = codes(`
  AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BOV BRL BSD BTN BWP BYN BZD CAD CDF CHE
  CHF CHW CLF CLP CNY COP COU CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD
  HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD
  MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR
  RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH
  UGX USD USN UYI UYU UYW UZS VED VES VND VUV WST XAD XAF XAG XAU XBA XBB XBC XBD XCD XCG XDR XOF XPD XPF XPT XSU XTS
  XUA XXX YER ZAR ZMW ZWG

  ADP AFA ALK AOK AON AOR ARA ARP ARY ATS AYM AZM BAD BEC BEF BEL BGJ BGK BGL BOP BRB BRC BRE BRN BRR BUK BYB BYR CHC
  CSD CSJ CSK CUC CYP DDM DEM ECS ECV EEK ESA ESB ESP FIM FRF GEK GHC GHP GNE GNS GQE GRD GWE GWP HRD HRK IEP ILP ILR
  ISJ ITL LAJ LSM LTL LTT LUC LUF LUL LVL LVR MGF MLF MRO MTL MTP MVQ MWP MXP MZE MZM NIC NLG PEH PEI PES PLZ PTE RHD
  ROK ROL RUR SDD SDP SIT SKK SLL SRG STD SUR TJR TMM TPE TRL UAK UGS UGW USS UYN UYP VEB VEF VNC XEU XFO XFU XRE YDD
  YUD YUM YUN ZAL ZMK ZRN ZRZ ZWC ZWD ZWL ZWN ZWR
`);

/** ISO 3166-1 alpha-2. */
const COUNTRIES = codes(`
  AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC
  CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD
  GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH
  KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW
  MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC
  SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY
  UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW
`);

/** The codes that ISO 3166-1 leaves to its users, as `XK` for Kosovo. */
const USER_COUNTRY = /^(?:AA|Q[M-Z]|X[A-Z]|ZZ)$/;

const COUNTRY_FIELDS = ['country', 'country_of_formation'] as const;

/** Codes that OCF takes from a standard but whose schema only gives their form. */
export function checkCodes(book: Book, report: Reporter): void {
  for (const record of book.allRecords) {
    const currencies = new Set<string>();
    const countries = new Set<string>();
    forEachObject(record.data, (object) => {
      const currency = textOf(object, 'currency');
      // One that breaks the form is a schema violation.
      if (currency !== undefined && /^[A-Z]{3}$/.test(currency) && !CURRENCIES.has(currency)) currencies.add(currency);
      for (const field of COUNTRY_FIELDS) {
        const country = textOf(object, field);
        if (country === undefined || !/^[A-Z]{2}$/.test(country)) continue;
        if (!COUNTRIES.has(country) && !USER_COUNTRY.test(country)) countries.add(country);
      }
    });
    for (const code of currencies) {
      report.add('unknown_currency', {
        record,
        path: code,
        message: `${record.subject} uses the currency ${code}, which ISO 4217 does not have`,
        details: { code },
      });
    }
    for (const code of countries) {
      report.add('unknown_country_code', {
        record,
        path: code,
        message: `${record.subject} uses the country ${code}, which ISO 3166-1 does not have`,
        details: { code },
      });
    }
  }
}
