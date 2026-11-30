import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import { needsMfaStep, type AalLevel } from '../lib/mfa'

export interface AalState {
  currentLevel: AalLevel | string | null
  nextLevel: AalLevel | string | null
}

interface AuthContextValue {
  /** true khi đã cấu hình VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. */
  configured: boolean
  user: User | null
  session: Session | null
  loading: boolean
  /** Mức đảm bảo xác thực của phiên hiện tại (null khi chưa đăng nhập). */
  aal: AalState | null
  /** true khi phiên đã đăng nhập nhưng còn thiếu bước nhập mã MFA. */
  mfaRequired: boolean
  /** Tính lại AAL từ phiên hiện tại (sau khi xác minh/gỡ factor). */
  refreshAal: () => Promise<void>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue>({
  configured: isSupabaseConfigured,
  user: null,
  session: null,
  loading: false,
  aal: null,
  mfaRequired: false,
  refreshAal: async () => {},
  signOut: async () => {},
})

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [aal, setAal] = useState<AalState | null>(null)
  const [loading, setLoading] = useState<boolean>(isSupabaseConfigured)
  // Số thứ tự lần tính AAL gần nhất: tránh một lần tính cũ (chậm) ghi đè
  // kết quả của lần tính mới hơn khi phiên đổi nhanh liên tiếp.
  const aalSeqRef = useRef(0)
  // User id mà giá trị AAL hiện tại thuộc về (null = chưa tính AAL cho
  // user nào, hoặc phiên đã kết thúc). Dùng để phân biệt "AAL chưa biết
  // vì đăng nhập mới" (phải chặn fail-closed) với "AAL đã biết của đúng
  // user này, chỉ đang tính lại ở nền" (không được gỡ cây trang). Ref
  // được cập nhật ngay trước setAal trong computeAal nên lần render do
  // setAal kích hoạt luôn đọc được giá trị khớp với AAL mới.
  const aalUserIdRef = useRef<string | null>(null)

  // getAuthenticatorAssuranceLevel() không tham số đọc JWT + danh sách
  // factor ngay trong phiên cục bộ nên nhanh và không dùng mạng; khi lỗi
  // thì giữ nguyên giá trị AAL hiện tại. Giá trị đó không bao giờ là AAL
  // của user KHÁC: listener bên dưới đặt lại AAL + chủ sở hữu ngay khi
  // đổi user/đăng xuất, nên một lỗi tính AAL tối đa chỉ giữ lại AAL cũ
  // của CHÍNH user hiện tại — mfaRequired coi AAL chưa từng tính cho
  // user của phiên là cần MFA (fail-closed).
  const computeAal = useCallback(async (currentSession: Session | null): Promise<void> => {
    const seq = ++aalSeqRef.current
    if (!supabase || !currentSession) {
      if (seq === aalSeqRef.current) {
        aalUserIdRef.current = null
        setAal(null)
      }
      return
    }
    try {
      const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
      if (error) throw error
      if (seq !== aalSeqRef.current) return
      aalUserIdRef.current = currentSession.user.id
      setAal({ currentLevel: data.currentLevel, nextLevel: data.nextLevel })
    } catch (err) {
      console.warn('Không tính được mức xác thực MFA, giữ nguyên trạng thái cũ:', err)
    }
  }, [])

  const refreshAal = useCallback(async () => {
    if (!supabase) return
    const {
      data: { session: currentSession },
    } = await supabase.auth.getSession()
    await computeAal(currentSession)
  }, [computeAal])

  useEffect(() => {
    if (!supabase) {
      // Chưa cấu hình Supabase: không có phiên đăng nhập, app vẫn chạy
      // để hiển thị hướng dẫn cấu hình (không gọi API giả).
      setLoading(false)
      return
    }
    let cancelled = false
    supabase.auth
      .getSession()
      .then(async ({ data }) => {
        if (cancelled) return
        setSession(data.session)
        // Tính AAL xong mới hết loading: tránh RequireAuth cho phiên
        // aal1 vào trang trong trước khi biết tài khoản cần bước MFA.
        await computeAal(data.session)
      })
      .catch(() => {
        if (!cancelled) setSession(null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    const { data: listener } = supabase.auth.onAuthStateChange((event, next) => {
      if (cancelled) return
      // Đặt lại AAL ĐỒNG BỘ khi phiên THẬT SỰ đổi chủ: không render nào
      // được dùng AAL của user cũ cho user mới trong lúc chờ tính AAL
      // bất đồng bộ xong. Nhưng supabase-js cũng phát lại SIGNED_IN cho
      // CÙNG một user khi tab được focus lại / phiên được khôi phục —
      // đặt lại AAL ở đó làm mfaRequired fail-closed gỡ TOÀN BỘ cây
      // trang rồi dựng lại từ đầu, người dùng thấy như trang tự tải
      // lại và mất mọi việc đang làm dở (test máy thật 30/11/2026).
      // Vì vậy SIGNED_IN cho cùng user id với AAL hiện tại thì KHÔNG
      // đặt lại: vẫn cập nhật session và tính lại AAL ở nền, kết quả
      // tính lại chỉ đổi hiển thị nếu mức thật sự đổi. Không đặt lại ở
      // TOKEN_REFRESHED — làm mới token giữ nguyên AAL.
      if (event === 'SIGNED_OUT' || event === 'PASSWORD_RECOVERY') {
        aalUserIdRef.current = null
        setAal(null)
      } else if (event === 'SIGNED_IN') {
        const nextUserId = next?.user?.id ?? null
        if (nextUserId === null || nextUserId !== aalUserIdRef.current) {
          aalUserIdRef.current = null
          setAal(null)
        }
      }
      setSession(next)
      void computeAal(next)
    })
    return () => {
      cancelled = true
      listener.subscription.unsubscribe()
    }
  }, [computeAal])

  const signOut = async () => {
    if (!supabase) return
    await supabase.auth.signOut()
    setSession(null)
    aalUserIdRef.current = null
    setAal(null)
  }

  // Fail-closed theo đúng user của phiên: AAL chưa từng được tính cho
  // user này (đăng nhập mới/đổi user — aalUserIdRef chưa khớp) hoặc
  // đang là null thì coi như cần MFA, để không render nào cho phiên
  // aal1 lọt vào Dashboard trong lúc chờ tính AAL. Ngược lại, khi AAL
  // đã tính cho đúng user hiện tại thì quyết định chỉ theo mức đã biết
  // của chính user đó — một lần tính lại ở nền không được gỡ cây trang.
  const mfaRequired =
    session !== null &&
    (aalUserIdRef.current !== session.user.id ||
      aal === null ||
      needsMfaStep(aal.currentLevel, aal.nextLevel))

  return (
    <AuthContext.Provider
      value={{
        configured: isSupabaseConfigured,
        user: session?.user ?? null,
        session,
        loading,
        aal,
        mfaRequired,
        refreshAal,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext)
}
