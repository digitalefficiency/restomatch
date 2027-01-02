import type { Shape } from '../../../../translate';
import type { he } from '../../../components/he';

/** components — th overlay (Thai). */
export const components: Shape<typeof he> = {
  spinner: { loading: 'กำลังโหลด' },
  loadMore: { label: 'โหลดเพิ่ม' },
  breadcrumbs: { label: 'เส้นทางหน้า' },
  toast: {
    region: 'การแจ้งเตือน',
    dismiss: 'ปิดการแจ้งเตือน',
  },
  errors: {
    generic: 'เกิดข้อผิดพลาด กรุณาลองใหม่',
    network: 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่',
    forbidden: 'คุณไม่มีสิทธิ์ทำสิ่งนี้',
    notFound: 'ไม่พบรายการนี้ — อาจถูกลบไปแล้ว',
    validation: 'ข้อมูลบางช่องไม่ถูกต้อง กรุณาตรวจแล้วลองใหม่',
    tooMany: 'ลองหลายครั้งเกินไป รอสักครู่แล้วลองใหม่',
  },
  entitlement: {
    features: {
      advanced_analytics: 'การวิเคราะห์ขั้นสูง',
      accounting_export: 'ส่งออกข้อมูลบัญชี',
      whatsapp_alerts: 'แจ้งเตือนทาง WhatsApp',
      integrations: 'การเชื่อมต่อระบบ',
      chain: 'เครือสาขา',
      other: 'ฟีเจอร์นี้',
    },
    compactTitle: 'อัปเกรดเพื่อใช้ {feature}',
    compactBody: 'ฟีเจอร์นี้มีในแพ็กเกจแบบเสียเงิน',
    compactCta: 'ดูแพ็กเกจ',
    title: 'อัปเกรดแพ็กเกจเพื่อใช้ {feature}',
    body: '{feature} มีในแพ็กเกจแบบเสียเงิน อัปเกรดบัญชีเพื่อใช้ได้ทั้งหมด',
    cta: 'ดูแพ็กเกจและอัปเกรด',
    newWork: {
      trialGrace: 'ช่วงทดลองใช้สิ้นสุดเมื่อ {date} ระบบอ่านบิลใหม่ถึง {until}',
      trialStopped: 'ระบบไม่ได้อ่านบิลใหม่ ช่วงทดลองใช้สิ้นสุดเมื่อ {date}',
      paymentFailed: 'การเรียกเก็บเงินล่าสุดไม่สำเร็จ ระบบยังอ่านบิลใหม่อยู่',
      canceledUntil: 'ยกเลิกแพ็กเกจแล้ว ระบบอ่านบิลใหม่ถึง {until}',
      canceledOn: 'ระบบไม่ได้อ่านบิลใหม่ แพ็กเกจสิ้นสุดเมื่อ {date}',
      canceled: 'ระบบไม่ได้อ่านบิลใหม่ แพ็กเกจถูกยกเลิก',
      management: 'ตอนนี้ระบบไม่ได้อ่านบิลใหม่ โปรดคุยกับเจ้าของร้าน',
      floor: 'บิลใหม่กำลังรออยู่ โปรดคุยกับเจ้าของร้าน',
      kept: 'ข้อมูลที่มีอยู่ยังเปิดดูและดาวน์โหลดได้',
      actions: { plans: 'เลือกแพ็กเกจ', contact: 'ติดต่อเรา' },
    },
  },
  errorNotice: { title: 'เกิดข้อผิดพลาด' },
  activity: {
    types: {
      invoice_received: 'ได้รับบิล',
      invoice_matched: 'ตรวจเทียบบิลแล้ว',
      discrepancy_approved: 'เรียกคืนจากผู้จำหน่ายแล้ว',
      discrepancy_rejected: 'ชำระตามที่เรียกเก็บ',
      alias_learned: 'เรียนรู้ชื่อสินค้าใหม่',
      sync_completed: 'ซิงค์ข้อมูลเสร็จแล้ว',
      other: 'อัปเดต',
    },
    invoiceReceivedNumbered: 'ได้รับบิล {number}',
    consolidatedReceivedNumbered: 'ได้รับบิลรวม {number}',
    inclVat: '{amount} รวม VAT',
    exclVat: '{amount} ก่อน VAT', // review
    vat: '{amount} VAT', // review
    supplierAgreed: 'ผู้จำหน่ายตอบว่า: ตกลง', // review
    lines: '{count, plural, other {# รายการ}}', // review
    matchesOrder: 'ตรงกับใบสั่งซื้อและการรับสินค้า',
    matchesReceipt: 'ตรงกับสินค้าที่ได้รับ', // review
    awaitingDeliveryNotes: 'รอเทียบกับใบส่งของสัปดาห์นี้',
    invoiceMatchedNumbered: 'ตรวจเทียบบิล {number} แล้ว',
    discrepancyOne: 'ไม่ตรงกัน 1 รายการ',
    discrepancies: 'ไม่ตรงกัน {count} รายการ',
    potentialLoss: '{amount} ในรายการที่ไม่ตรงกัน',
    savings: 'เรียกคืน {amount}',
    matchesOrderAndReceipt: 'ตรงกับใบสั่งซื้อและการรับสินค้า',
    awaitingMonthlyMatch: 'รอเทียบกับใบส่งของเดือนนี้',
    awaitingPoLink: 'รอเชื่อมกับใบสั่งซื้อ',
    noPoLinked: 'ยังไม่ได้เชื่อมใบสั่งซื้อ',
    toReviewOne: 'มี 1 รายการที่ต้องตรวจสอบ',
    toReview: 'มี {count} รายการที่ต้องตรวจสอบ',
    empty: 'ยังไม่มีความเคลื่อนไหว',
  },
};
