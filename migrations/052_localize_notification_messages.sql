UPDATE public.notifications
SET title = 'Đã cập nhật ngày thu hoạch dự kiến',
    message = CASE
      WHEN message LIKE 'Expected harvest date changed to %'
        THEN 'Ngày thu hoạch dự kiến đã được đổi thành ' || substr(message, length('Expected harvest date changed to ') + 1)
      ELSE message
    END
WHERE title = 'Expected harvest date updated'
   OR message LIKE 'Expected harvest date changed to %';

UPDATE public.notifications
SET title = 'Nấm đã sẵn sàng thu hoạch',
    message = 'Vui lòng chọn nhận nấm tại trang trại hoặc giao hàng bên ngoài.'
WHERE title = 'Mushrooms ready for harvest'
  AND message = 'Please choose pickup at the farm or external delivery.';

UPDATE public.notifications
SET title = 'Đã nhận thanh toán - cần hoàn tiền',
    message = 'Thanh toán của bạn đã được nhận sau khi thời gian giữ phiên trồng hết hạn và tài nguyên cần thiết không còn khả dụng. Chúng tôi sẽ xử lý hoàn tiền cho bạn.'
WHERE title = 'Payment received - refund required'
  AND message = 'Your payment was received after the cultivation hold expired and the required resources are no longer available. Our team will process your refund.';

UPDATE public.notifications
SET title = 'Phôi nấm của bạn đang được chuẩn bị',
    message = 'Phôi nấm của bạn đã được phân bổ và đang chờ trang trại xử lý.'
WHERE title = 'Your spawn is being prepared'
  AND message = 'Your mushroom spawn has been allocated and is awaiting farm processing.';

UPDATE public.notifications
SET title = 'Yêu cầu chẩn đoán mới',
    message = CASE
      WHEN message ~ '^New expert consultation requested for issue ([0-9]+)\.$'
        THEN 'Trang trại đã gửi yêu cầu tư vấn cho sự cố #' || regexp_replace(message, '[^0-9]', '', 'g') || '.'
      ELSE message
    END
WHERE title = 'New mushroom diagnosis request';

UPDATE public.notifications
SET title = 'Trang trại đã gửi kết quả xử lý',
    message = CASE
      WHEN message ~ '^Farm operator submitted a treatment update for issue ([0-9]+)\.$'
        THEN 'Trang trại đã gửi kết quả xử lý sự cố #' || regexp_replace(message, '[^0-9]', '', 'g') || ' để chuyên gia đánh giá.'
      ELSE message
    END
WHERE title = 'Treatment update submitted';

UPDATE public.notifications
SET title = 'Chuyên gia đã duyệt kết quả xử lý',
    message = CASE
      WHEN message ~ '^Expert approved the treatment update; issue ([0-9]+) remains under monitoring\.$'
        THEN 'Chuyên gia đã duyệt kết quả xử lý. Trang trại tiếp tục theo dõi sự cố #' ||
             regexp_replace(message, '[^0-9]', '', 'g') || '.'
      ELSE message
    END
WHERE title = 'Treatment approved';

UPDATE public.notifications
SET title = 'Sự cố đã được giải quyết',
    message = CASE
      WHEN message ~ '^Expert confirmed issue ([0-9]+) is resolved\.$'
        THEN 'Chuyên gia đã xác nhận sự cố #' || regexp_replace(message, '[^0-9]', '', 'g') || ' đã được giải quyết.'
      WHEN message ~ '^Expert closed consultation ([0-9]+) and resolved issue ([0-9]+)\.$'
        THEN 'Chuyên gia đã kết thúc tư vấn #' ||
             (string_to_array(trim(regexp_replace(message, '[^0-9]+', ' ', 'g')), ' '))[1] ||
             ' và xác nhận sự cố #' ||
             (string_to_array(trim(regexp_replace(message, '[^0-9]+', ' ', 'g')), ' '))[2] ||
             ' đã được giải quyết.'
      ELSE message
    END
WHERE title = 'Issue resolved';

UPDATE public.notifications
SET title = 'Tin nhắn tư vấn mới',
    message = CASE
      WHEN message = 'New photo attached' THEN 'Đã gửi ảnh mới.'
      ELSE message
    END
WHERE title = 'New consultation message';

UPDATE public.notifications
SET title = 'Chuyên gia đã tiếp nhận yêu cầu tư vấn'
WHERE title = 'Expert accepted consultation';

UPDATE public.notifications
SET title = 'Chuyên gia cần thêm thông tin'
WHERE title = 'More information requested';

UPDATE public.notifications
SET title = 'Chuyên gia đã gửi chẩn đoán',
    message = CASE
      WHEN message ~ '^Expert provided a diagnosis and treatment plan for issue "'
        THEN 'Chuyên gia đã gửi chẩn đoán và hướng xử lý cho sự cố “' ||
             substring(message from 'issue "(.+)"\.$') ||
             '”.'
      ELSE message
    END
WHERE title = 'Expert diagnosis available';

UPDATE public.notifications
SET title = 'Khiếu nại giao hàng nấm'
WHERE title = 'Harvest delivery complaint';
