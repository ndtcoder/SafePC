/**
 * Logic xác thực hai lớp (MFA) TOTP cho tài khoản phụ huynh.
 *
 * Mọi thao tác MFA đều qua Supabase Auth (`supabase.auth.mfa.*`): factor
 * TOTP nằm trong schema auth của Supabase, Dashboard không tự lưu secret
 * hay mã khôi phục ở bất kỳ bảng nào. File này chỉ chứa logic thuần
 * (chuẩn hóa mã, chọn factor, quyết định có cần bước MFA không) để kiểm
 * chứng được mà không cần gọi API thật; các component gọi API trực tiếp
 * qua client Supabase.
 */

/** Mã TOTP của app authenticator luôn có đúng 6 chữ số. */
export const MFA_CODE_LENGTH = 6

/** Mức đảm bảo xác thực (AAL) của phiên Supabase. */
export type AalLevel = 'aal1' | 'aal2'

/**
 * Phiên có cần bước nhập mã MFA không: tài khoản đã có factor đã xác minh
 * (mức tiếp theo là aal2) nhưng phiên hiện tại chưa đạt aal2. Khi không có
 * phiên (cả hai đều null) thì không cần — trang đăng nhập xử lý như cũ.
 */
export function needsMfaStep(
  currentLevel: AalLevel | string | null,
  nextLevel: AalLevel | string | null,
): boolean {
  return nextLevel === 'aal2' && currentLevel !== 'aal2'
}

/**
 * Chuẩn hóa mã người dùng nhập/dán: chỉ giữ chữ số, bỏ khoảng trắng, dấu
 * gạch ngang và mọi ký tự khác. Mã dán từ app authenticator đôi khi kèm
 * khoảng trắng (VD "123 456").
 */
export function normalizeMfaCode(input: string): string {
  return input.replace(/[^0-9]/g, '')
}

/** Mã hợp lệ để gửi lên server: đúng 6 chữ số, không gì khác. */
export function isValidMfaCode(code: string): boolean {
  return code.length === MFA_CODE_LENGTH && /^[0-9]{6}$/.test(code)
}

/**
 * Chuẩn hóa mã QR trả về từ `mfa.enroll()` thành chuỗi SVG thô để
 * render INLINE trong trang (MfaSection dùng dangerouslySetInnerHTML),
 * thay cho đường `<img src="data:...">` cũ: đường cũ phụ thuộc vào
 * định dạng payload server trả — nếu server trả data URI hoàn chỉnh
 * thì tiền tố bị gấp đôi và ảnh vỡ lặng lẽ (test máy thật 28/11/2026:
 * khung QR trống, chỉ còn mã nhập tay), còn SVG thô thì kích thước nội
 * tại của nó cũng không đảm bảo vừa khung.
 *
 * Chấp nhận 3 dạng đầu vào:
 * - SVG thô (bắt đầu bằng "<svg" sau khi cắt khoảng trắng): dùng thẳng.
 * - Data URI `data:image/svg+xml...,...` chưa base64: bỏ tiền tố; nếu
 *   payload đã trim bắt đầu bằng "<" thì đó là SVG THÔ server gửi kèm
 *   (không hề mã hóa phần trăm) nên dùng nguyên văn — decodeURIComponent
 *   ở đây sẽ ném lỗi với ký tự "%" trần (VD width="100%") hoặc giải mã
 *   sai lặng lẽ khi SVG tình cờ chứa dãy "%xx" hợp lệ. Chỉ khi payload
 *   không bắt đầu bằng "<" mới decodeURIComponent, và nếu giải mã ném
 *   lỗi thì quay về dùng payload nguyên văn thay vì bỏ mã QR.
 * - Data URI có ";base64" trong phần đầu: bỏ tiền tố rồi atob.
 * SVG của Supabase còn mở đầu bằng khai báo XML `<?xml ... ?>` (và có
 * thể có DOCTYPE) TRƯỚC thẻ <svg> — test máy thật 30/11/2026: chính
 * phần mở đầu này làm kiểm tra tiền tố "<svg" trượt và mã QR bị bỏ oan.
 * Vì vậy sau khi giải mã (áp dụng cho cả SVG thô), phần mở đầu không
 * thuộc SVG — khoảng trắng, khai báo XML, DOCTYPE — được cắt bỏ ở đầu
 * chuỗi trước khi kiểm tra thẻ <svg>; nội dung sau thẻ <svg> không
 * bị đụng tới.
 * Mọi dạng khác (rỗng, thiếu thẻ đóng) trả null để giao diện báo rõ
 * "không hiển thị được mã QR" thay vì khung trống.
 * Không cần thư viện QR nào: mã QR do chính Supabase Auth sinh ra.
 *
 * Vì chuỗi này được render bằng dangerouslySetInnerHTML, việc chỉ kiểm
 * tra tiền tố "<svg" là CHƯA đủ: payload như `<svg onload="...">` hay
 * `<svg><script>...</script></svg>` vẫn lọt và thực thi được trong
 * trang. Vì vậy chuỗi ứng viên luôn được parse bằng DOMParser
 * (image/svg+xml) rồi KHỬ TRÙNG cây (gỡ phần tử nguy hiểm, thuộc tính
 * sự kiện on*, href javascript:) và chỉ serialize phần tử gốc <svg> —
 * nội dung thừa sau thẻ đóng tự bị loại. Mọi lỗi parse/khử trùng đều
 * trả null (không throw).
 */
export function normalizeQrSvg(raw: string): string | null {
  try {
    if (typeof raw !== 'string') return null
    let svg = raw.trim()
    if (svg.startsWith('data:image/svg+xml')) {
      const commaIndex = svg.indexOf(',')
      if (commaIndex < 0) return null
      const header = svg.slice(0, commaIndex)
      const payload = svg.slice(commaIndex + 1)
      if (header.includes(';base64')) {
        try {
          svg = atob(payload)
        } catch {
          return null
        }
      } else if (payload.trim().startsWith('<')) {
        // Payload là SVG thô (server gửi nguyên văn, không mã hóa
        // phần trăm): dùng thẳng, không decodeURIComponent.
        svg = payload
      } else {
        try {
          svg = decodeURIComponent(payload)
        } catch {
          // Giải mã lỗi: quay về payload nguyên văn thay vì trả null —
          // khâu khử trùng bên dưới vẫn là chốt chặn an toàn cuối cùng.
          svg = payload
        }
      }
      svg = svg.trim()
    }
    svg = stripSvgPreamble(svg)
    if (!svg.startsWith('<svg') || !svg.includes('</svg>')) return null
    return sanitizeQrSvg(svg)
  } catch {
    return null
  }
}

/**
 * Cắt phần mở đầu KHÔNG thuộc SVG ở đầu chuỗi: khoảng trắng, khai báo
 * XML `<?xml ... ?>` và DOCTYPE (nếu có), lặp lại theo đúng thứ tự đó
 * cho tới khi gặp nội dung khác. Chỉ cắt ở đầu chuỗi; nội dung từ thẻ
 * <svg> trở đi giữ nguyên. Khai báo/DOCTYPE không khép (thiếu "?>"/
 * ">") thì dừng cắt và để kiểm tra "<svg" phía sau tự trả null.
 */
function stripSvgPreamble(svg: string): string {
  let rest = svg.replace(/^\s+/, '')
  for (;;) {
    if (rest.startsWith('<?xml')) {
      const end = rest.indexOf('?>')
      if (end < 0) break
      rest = rest.slice(end + 2).replace(/^\s+/, '')
      continue
    }
    if (/^<!doctype/i.test(rest)) {
      const end = rest.indexOf('>')
      if (end < 0) break
      rest = rest.slice(end + 1).replace(/^\s+/, '')
      continue
    }
    break
  }
  return rest
}

/**
 * Parse + khử trùng một chuỗi SVG ứng viên rồi serialize phần tử gốc.
 * Trả null khi tài liệu có parsererror, phần tử gốc không phải <svg>,
 * hoặc có bất kỳ ngoại lệ nào. Tách riêng để normalizeQrSvg chỉ lo
 * phần giải mã đầu vào.
 */
function sanitizeQrSvg(svg: string): string | null {
  try {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
    if (doc.querySelector('parsererror')) return null
    const root = doc.documentElement
    if (!root || root.tagName.toLowerCase() !== 'svg') return null
    // Gỡ các phần tử nguy hiểm ở mọi độ sâu (kể cả lồng trong <svg>).
    const dangerous = root.querySelectorAll('script, foreignObject')
    for (const el of Array.from(dangerous)) el.remove()
    // Khử trùng thuộc tính trên gốc và mọi phần tử con.
    const elements = [root, ...Array.from(root.querySelectorAll('*'))]
    for (const el of elements) {
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase()
        if (name.startsWith('on')) {
          el.removeAttribute(attr.name)
          continue
        }
        if (name === 'href' || name === 'xlink:href') {
          const value = attr.value.trim().toLowerCase()
          if (value.startsWith('javascript:')) {
            el.removeAttribute(attr.name)
          }
        }
      }
    }
    return new XMLSerializer().serializeToString(root)
  } catch {
    return null
  }
}

/**
 * Hiển thị secret TOTP theo nhóm 4 ký tự để dễ nhập tay vào app
 * authenticator (VD "ABCD EFGH IJKL MNOP"). Chỉ dùng để hiển thị và
 * sao chép cho dễ đọc; giá trị gốc không có khoảng trắng.
 */
export function groupMfaSecret(secret: string): string {
  const compact = secret.replace(/\s+/g, '').toUpperCase()
  const groups: string[] = []
  for (let i = 0; i < compact.length; i += 4) {
    groups.push(compact.slice(i, i + 4))
  }
  return groups.join(' ')
}

/**
 * Hình dạng tối thiểu của một MFA factor mà Dashboard cần. Khớp về mặt
 * cấu trúc với kiểu `Factor` của supabase-js nên dùng được trực tiếp với
 * dữ liệu từ `mfa.listFactors()` mà không cần import kiểu của thư viện.
 */
export interface MfaFactorView {
  id: string
  factor_type: string
  status: string
  friendly_name?: string
  created_at: string
}

/** Factor TOTP đã xác minh (đang bảo vệ tài khoản). */
export function isVerifiedTotpFactor(factor: MfaFactorView): boolean {
  return factor.factor_type === 'totp' && factor.status === 'verified'
}

/** Factor TOTP đăng ký dở (đã tạo nhưng chưa nhập mã xác nhận lần đầu). */
export function isUnverifiedTotpFactor(factor: MfaFactorView): boolean {
  return factor.factor_type === 'totp' && factor.status === 'unverified'
}

/**
 * Tài khoản có factor ĐÃ xác minh loại khác TOTP (phone, webauthn,
 * recovery_code — tạo từ nơi khác) không. Dashboard không thách thức
 * được các factor này nên bước đăng nhập phải hướng tới đường khôi phục
 * qua quản trị Supabase thay vì gợi ý đăng nhập lại.
 */
export function hasVerifiedNonTotpFactor(factors: MfaFactorView[]): boolean {
  return factors.some((f) => f.factor_type !== 'totp' && f.status === 'verified')
}

/**
 * Chọn factor để thách thức ở bước đăng nhập: factor TOTP đã xác minh
 * lâu đời nhất (tạo trước nhất). Dashboard chỉ hỗ trợ factor TOTP của
 * app authenticator; factor loại khác (phone, webauthn) — nếu có do tạo
 * từ nơi khác — không được chọn, và bước đăng nhập sẽ báo rõ giới hạn
 * này thay vì im lặng bỏ qua MFA.
 */
export function selectChallengeFactor(factors: MfaFactorView[]): MfaFactorView | null {
  const verified = factors.filter(isVerifiedTotpFactor)
  if (verified.length === 0) return null
  verified.sort((a, b) => a.created_at.localeCompare(b.created_at))
  return verified[0]
}
