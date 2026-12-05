using SafePC.Agent.Shared;

namespace SafePC.Agent.Service;

/// <summary>
/// Danh sách domain trang học tập phổ biến do SafePC CHỌN TAY (ví dụ
/// Hocmai, VioEdu, Khan Academy, Wikipedia) — dùng cho tùy chọn "luôn
/// cho phép trang học tập" của rule website mode 'allowlist' và
/// 'allowlist_by_time'.
///
/// NGUỒN GỐC: file text nhúng (embedded resource)
/// <c>CategoryData/education.txt</c> trong assembly SafePC.Agent.Shared,
/// viết tay và rà soát bởi SafePC — KHÔNG sinh tự động, KHÔNG nhập từ
/// nguồn ngoài (khác hẳn 6 danh mục chặn của
/// <see cref="DomainCategoryLists"/>, vốn sinh bởi script nhập list công
/// khai). Cập nhật danh sách = sửa file education.txt rồi build lại
/// Agent; không có đường cập nhật lúc chạy.
///
/// HỢP ĐỒNG LIÊN DỰ ÁN: Dashboard chỉ mang CỜ <c>includeEducation</c>
/// trong config rule (chỉ ghi khóa khi bật — xem ruleConfig.ts phía
/// Dashboard); danh sách domain giáo dục nằm DUY NHẤT ở đây, Agent mở
/// rộng lúc xuất domain_rules.json (<see cref="DomainRulesPublisher"/>).
/// Khóa vắng mặt hoặc false = hành vi allowlist cũ nguyên vẹn.
///
/// Nạp đúng mẫu <see cref="DomainCategoryLists"/>: bỏ dòng trống và
/// dòng bắt đầu bằng '#', trim từng dòng, giữ nguyên thứ tự trong file
/// (file đã sắp xếp alphabet). Resource thiếu (lỗi đóng gói) thì mảng
/// rỗng — fail-open như danh mục: rule allowlist vẫn xuất bản bình
/// thường, chỉ thiếu phần domain giáo dục.
/// </summary>
internal static class EducationDomainList
{
    /// <summary>Mọi domain giáo dục dựng sẵn, theo thứ tự trong file dữ liệu. Chỉ đọc, không sửa lúc chạy.</summary>
    public static readonly string[] All = Load();

    private static string[] Load()
    {
        const string resourceName = "SafePC.Agent.Shared.CategoryData.education.txt";
        using Stream? stream = typeof(AgentConstants).Assembly.GetManifestResourceStream(resourceName);
        if (stream is null)
        {
            return Array.Empty<string>();
        }

        using var reader = new StreamReader(stream);
        var domains = new List<string>();
        string? line;
        while ((line = reader.ReadLine()) is not null)
        {
            string value = line.Trim();
            if (value.Length == 0 || value.StartsWith('#'))
            {
                continue;
            }

            domains.Add(value);
        }

        return domains.ToArray();
    }
}
