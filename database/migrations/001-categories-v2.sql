-- Replace the original demo categories with the Task Tracker category set.
-- Existing tasks are moved to the closest new category. Safe to run more than once.
INSERT IGNORE INTO categories (name, color) VALUES
 ('Content Creation', '#db2777'), ('Hardware', '#7c3aed'), ('Software', '#059669'), ('3D Design', '#0891b2'),
 ('General', '#2563eb'), ('Testing', '#d97706'), ('Inventory', '#0f766e'), ('Others', '#64748b');

UPDATE tasks t JOIN categories old ON old.id = t.category_id
  JOIN categories nw ON nw.name = CASE old.name
    WHEN 'Robotics' THEN 'Hardware' WHEN 'IoT' THEN 'Hardware'
    WHEN 'Presentation' THEN 'Content Creation' WHEN 'Content' THEN 'Content Creation'
    WHEN 'Workshop' THEN 'General' WHEN 'Operations' THEN 'General' END
SET t.category_id = nw.id;

DELETE FROM categories WHERE name IN ('Robotics', 'IoT', 'Presentation', 'Content', 'Workshop', 'Operations');
