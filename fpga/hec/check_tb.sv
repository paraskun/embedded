`timescale 1ns / 1ps

module check_tb();

    logic        clk = 1'b0;
    logic        rst = 1'b0;
    logic [39:0] hdr = 40'b0;
    logic        busy;
    logic        err;

    check DUT(
        .clk(clk),
        .rst(rst),
        .hdr(hdr),
        .busy(busy),
        .err(err)
    );

    always #5 clk = ~clk;

    function automatic [39:0] make_header(input [26:0] data);
        logic [38:0] div;
        integer      idx;

        begin
            div = {data, 12'b0};

            for (idx = 38; idx >= 12; idx = idx - 1) begin
                if (div[idx])
                    div = div ^ (39'h1539 << (idx - 12));
            end

            make_header = {data, div[11:0], (^data) ^ (^div[11:0])};
        end
    endfunction

    task automatic check_header(input [39:0] value, input expected_err);
        integer cycle;

        begin
            @(negedge clk);
            hdr = value;
            rst = 1'b1;

            @(posedge clk); #1;
            if (busy !== 1'b1 || err !== 1'b0)
                $fatal(1, "Reset failed: hdr=%h busy=%b err=%b", value, busy, err);

            @(negedge clk);
            rst = 1'b0;
            hdr = ~value;

            for (cycle = 1; cycle <= 27; cycle = cycle + 1) begin
                @(posedge clk); #1;

                if (busy !== (cycle < 27))
                    $fatal(1, "Incorrect busy: hdr=%h cycle=%0d busy=%b", value, cycle, busy);
                if (cycle < 27 && err !== 1'b0)
                    $fatal(1, "Error asserted while busy: hdr=%h cycle=%0d", value, cycle);
            end

            if (err !== expected_err)
                $fatal(1, "Incorrect result: hdr=%h expected err=%b got=%b", value, expected_err, err);

            repeat (3) begin
                @(negedge clk);
                hdr = ~hdr;

                @(posedge clk); #1;
                if (busy !== 1'b0 || err !== expected_err)
                    $fatal(1, "Result changed while idle: hdr=%h busy=%b err=%b", value, busy, err);
            end
        end
    endtask

    logic [26:0] dat;
    logic [39:0] frame;
    integer      i;

    initial begin
        check_header(make_header(27'b0), 1'b0);
        check_header(make_header(27'h7ffffff), 1'b0);

        for (i = 0; i < 27; i = i + 1)
            check_header(make_header(27'b1 << i), 1'b0);

        frame = make_header(27'h1234567);

        for (i = 0; i < 40; i = i + 1)
            check_header(frame ^ (40'b1 << i), 1'b1);

        for (i = 0; i < 1000; i = i + 1) begin
            dat = $urandom;
            frame = make_header(dat);

            check_header(frame, 1'b0);
            check_header(frame ^ (40'b1 << (i % 40)), 1'b1);
        end

        $display("PASS");
        $finish;
    end

    initial begin
        #2000000;
        $fatal(1, "Timeout");
    end

endmodule
