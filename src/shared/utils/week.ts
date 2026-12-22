/** 按本地日历生成日期，不以固定的 24 小时跨越夏令时边界。 */
export function LocalDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function RecentWeek(today: Date) {
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() - 6 + index);
    return { date: LocalDateKey(date), label: `${date.getMonth() + 1}/${date.getDate()}`, count: 0 };
  });
}
