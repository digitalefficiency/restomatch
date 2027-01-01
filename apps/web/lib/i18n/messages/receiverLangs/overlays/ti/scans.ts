import type { Shape } from '../../../../translate';
import type { he } from '../../../scans/he';

/** scans — ti overlay (Tigrinya). */
export const scans: Shape<typeof he> = {
  scannedInvoice: 'ዝተሳእለ ፋቱራ',
  secureLink: 'ውሑስ ሊንክ',
  pages: '{count, plural, =1 {ሓደ ገጽ} other {# ገጻት}}',
  localCopy: 'ኣብ ኮምፒዩተር ዘሎ ቅዳሕ (ንምምዕባል)',
  notLoading: 'ኣይጽዓንን ዘሎ? ፖፕ-ኣፕ ዝዓግት ወይ ፒ.ዲ.ኤፍ ክከፍት ዘይክእል ብራውዘር ምኽንያቱ ክኸውን ይኽእል።',
  openInTab: 'ኣብ ሓድሽ ታብ ክፈቱ',
};
