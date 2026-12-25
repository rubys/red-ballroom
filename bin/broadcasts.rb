# Live updates, as [stream, action, target], for the comparisons to check request by request.
#
# In a Rails runner (rails-post, rails-offline), after Rails boots: `Broadcasts.record!`, then
# `Broadcasts.take` after each request for what it asked showcase's turbo_cable to send. Jobs stay
# queued, so a broadcast "later" is counted when it is asked for, and once.
#
# For this app, started with RED_BALLROOM_COMPARE set, which writes each broadcast to standard
# error: `Broadcasts.sent(log, from)` reads those written to the log after byte `from`.
module Broadcasts
  @made = []

  def self.record!
    ActiveJob::Base.queue_adapter = :test
    made = @made
    TurboCable::Broadcastable.prepend(Module.new do
      define_method(:enqueue_broadcast_job) do |stream_name, action:, target: nil, **options|
        made << [stream_name.to_s, action.to_s, target.to_s]
        super(stream_name, action: action, target: target, **options)
      end

      define_method(:broadcast_action_now) do |stream_name, action:, target: nil, **options|
        made << [stream_name.to_s, action.to_s, (target || "#{self.class.name.underscore}_#{id}").to_s]
        super(stream_name, action: action, target: target, **options)
      end
    end)
  end

  def self.take
    taken = @made.dup
    @made.clear
    taken
  end

  def self.sent(log, from)
    File.binread(log, nil, from).to_s.force_encoding('utf-8').lines.filter_map do |line|
      next unless line.start_with?('broadcast ')
      topic, message = line.chomp.split(' ', 3).drop(1)
      html = JSON.parse(message)
      [topic, html[/<turbo-stream action="([^"]*)"/, 1].to_s, html[/<turbo-stream[^>]* target="([^"]*)"/, 1].to_s]
    end
  end

  # Rails' copy of the database is NAME.rails.sqlite3, which names its stream.
  def self.unsuffixed(made)
    made.map { |stream, *rest| [stream.delete_suffix('.rails'), *rest] }
  end
end
