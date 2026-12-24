# Production runs on Linux, where Ruby's sort_by keeps elements with equal keys in their original
# order; macOS's doesn't. Ballroom assignment sorts people by weight and partners by heats together,
# where ties are common, so sort the way production does (unless PLATFORM_SORT is set).
module StableSortBy
  def sort_by(&key)
    return to_enum(:sort_by) unless key
    each_with_index.map { |x, i| [key.call(x), i, x] }.
      sort { |a, b| (a[0] <=> b[0]).nonzero? || a[1] <=> b[1] }.map(&:last)
  end
end
unless ENV['PLATFORM_SORT']
  Array.prepend(StableSortBy)
  Enumerable.prepend(StableSortBy)
  Hash.prepend(StableSortBy)
end
