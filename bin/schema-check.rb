# Loaded by rails-json and rails-post once Rails has booted, on the harness's copy of a database.
#
# Showcase migrates a database before it serves it. A copy that lacks a table or column of
# db/schema.rb is refused: its errors would only be about what it lacks. A copy that lacks only an
# index gets it, since an index changes the order SQLite returns rows in, and so what Rails shows.

module SchemaCheck
  def self.run(showcase)
    schema = File.read(File.join(showcase, 'db/schema.rb'))
    connection = ActiveRecord::Base.connection
    tables = schema.scan(/create_table "(\w+)"(.*?)\n  end/m)

    missing = tables.flat_map do |table, body|
      next [table] unless connection.table_exists?(table)
      (body.scan(/^\s+t\.\w+ "(\w+)"/).flatten - connection.columns(table).map(&:name)).map { |column| "#{table}.#{column}" }
    end
    abort "old schema: lacks #{missing.join(', ')}" unless missing.empty?

    tables.each do |table, body|
      have = connection.indexes(table).map(&:name)
      body.scan(/^\s+t\.index \[([^\]]*)\], name: "(\w+)"(, unique: true)?/).each do |columns, name, unique|
        next if have.include?(name)
        connection.add_index(table, columns.scan(/"(\w+)"/).flatten, name: name, unique: !unique.nil?)
      end
    end
  end
end
